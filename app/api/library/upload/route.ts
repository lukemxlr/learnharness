import { FormBodyLimitError, readBoundedFormData } from "@/lib/bounded-form-data";
import { isValidLibraryEntryId } from "@/src/core";
import { LibraryValidationError, MAX_LIBRARY_UPLOAD_FILES, MAX_LIBRARY_ZIP_UPLOAD_BYTES, uploadToLibrary } from "@/src/server";

export async function POST(request: Request) {
	let form: FormData;
	try {
		form = await readBoundedFormData(request, MAX_LIBRARY_ZIP_UPLOAD_BYTES + 1024 * 1024, request.signal);
	} catch (error) {
		const oversized = error instanceof FormBodyLimitError;
		return Response.json({ error: oversized ? "Upload exceeds 100 MB." : "Invalid or cancelled upload." }, { status: oversized ? 413 : 400 });
	}
	const files = form.getAll("file");
	const paths = form.getAll("path");
	const parentId = form.get("parentId");
	if ((parentId !== null && !isValidLibraryEntryId(parentId)) || !files.length || files.length > MAX_LIBRARY_UPLOAD_FILES ||
		files.some((entry) => typeof entry === "string") ||
		(paths.length > 0 && (paths.length !== files.length || paths.some((entry) => typeof entry !== "string")))) {
		return Response.json({ error: "Invalid Study Library upload." }, { status: 400 });
	}
	try {
		return Response.json(await uploadToLibrary({
			parentId: typeof parentId === "string" ? parentId : null,
			files: await Promise.all((files as File[]).map(async (file, index) => ({
				relativePath: (paths[index] as string | undefined) ?? file.name,
				declaredMimeType: file.type,
				bytes: new Uint8Array(await file.arrayBuffer()),
			}))),
		}));
	} catch (error) {
		if (error instanceof LibraryValidationError) return Response.json({ error: error.message }, { status: error.statusCode });
		throw error;
	}
}
