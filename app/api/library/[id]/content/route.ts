import { createHash } from "node:crypto";
import fs from "node:fs";
import { libraryFileResponseHeaders, readLibraryDocumentExtracted, resolveLibraryEntryById } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const resolved = resolveLibraryEntryById(id);
	if (!resolved || resolved.entry.kind !== "file") return new Response(null, { status: 404 });
	const headers = new Headers(libraryFileResponseHeaders(resolved.entry));
	headers.set("Cache-Control", "private, no-store");
	const query = new URL(request.url).searchParams;
	if (query.get("preview") === "1") {
		const document = await readLibraryDocumentExtracted(resolved.entry, resolved.absPath);
		if (document) {
			const text = [`${resolved.entry.name} · ${document.unitsTotal} ${document.unitKind} · ${document.visualAssets.length} embedded images`, ...document.warnings, "", document.text].join("\n");
			return new Response(text, { headers: {
				"Content-Type": "text/plain; charset=utf-8", "Cache-Control": "private, no-store",
				"X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox",
			} });
		}
	}
	if (query.get("download") === "1") {
		headers.set("Content-Disposition", (headers.get("Content-Disposition") ?? "attachment").replace(/^inline/, "attachment"));
	}
	const bytes = fs.readFileSync(/* turbopackIgnore: true */ resolved.absPath);
	const version = query.get("version");
	if (version !== null && version !== createHash("sha256").update(bytes).digest("hex")) return new Response(null, { status: 409, headers });
	return new Response(new Uint8Array(bytes), { headers });
}
