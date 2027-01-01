import { renderSourceDocumentPage } from "@/src/server";
import type { SourceKind } from "@/src/core";

export const dynamic = "force-dynamic";

function parseKind(raw: string | null): SourceKind | null {
	if (raw === "library_file" || raw === "library") return "library_file";
	if (raw === "attachment") return "attachment";
	return null;
}

export async function GET(request: Request) {
	const query = new URL(request.url).searchParams;
	const kind = parseKind(query.get("kind"));
	const id = query.get("id")?.trim() ?? "";
	const page = Number(query.get("page"));
	if (!kind || !id || !Number.isSafeInteger(page) || page < 1) {
		return Response.json({ error: "Provide a source kind, id and page." }, { status: 400, headers: { "Cache-Control": "no-store" } });
	}
	const rendered = await renderSourceDocumentPage(kind, id, page, { versionHash: query.get("version") ?? undefined });
	if (!rendered) return new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
	return new Response(new Uint8Array(rendered.png), {
		headers: {
			"Content-Type": rendered.mimeType,
			"Cache-Control": "private, no-store",
			"X-Content-Type-Options": "nosniff",
		},
	});
}
