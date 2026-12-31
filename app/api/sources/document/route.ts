import { loadSourceDocument, loadSourceDocumentMeta } from "@/src/server";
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
	if (!kind || !id) {
		return Response.json({ error: "Provide a source kind and id." }, { status: 400, headers: { "Cache-Control": "no-store" } });
	}
	const metaOnly = query.get("meta") === "1";
	const payload = metaOnly
		? await loadSourceDocumentMeta(kind, id)
		: await loadSourceDocument(kind, id);
	return Response.json(payload, { headers: { "Cache-Control": "no-store" } });
}
