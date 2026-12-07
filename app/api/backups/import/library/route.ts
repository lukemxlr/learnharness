import { FormBodyLimitError, readBoundedFormData } from "@/lib/bounded-form-data";
import {
	assertProfileAdmitsOperation,
	clearLibraryTransfer,
	getBackupHttpStatus,
	MAX_LIBRARY_TRANSFER_FILE_BYTES,
	stageLibraryTransferFile,
} from "@/src/server";

export async function PUT(request: Request) {
	const transfer = new URL(request.url).searchParams.get("id") ?? "";
	try {
		const form = await readBoundedFormData(request, MAX_LIBRARY_TRANSFER_FILE_BYTES + 1024 * 1024, request.signal);
		const file = form.get("file");
		const fileId = form.get("fileId");
		if (!(file instanceof File) || typeof fileId !== "string") {
			return Response.json({ error: "A transfer file and file ID are required." }, { status: 400 });
		}
		// Read the body FIRST, then re-check admission immediately before the disk write.
		const bytes = new Uint8Array(await file.arrayBuffer());
		assertProfileAdmitsOperation();
		stageLibraryTransferFile(transfer, fileId, bytes);
		return new Response(null, { status: 204 });
	} catch (error) {
		const status = error instanceof FormBodyLimitError ? 413 : getBackupHttpStatus(error, 400);
		return Response.json({ error: error instanceof Error ? error.message : "Study Library transfer failed." }, { status });
	}
}

export function DELETE(request: Request) {
	try {
		assertProfileAdmitsOperation();
		clearLibraryTransfer(new URL(request.url).searchParams.get("id") ?? "");
		return new Response(null, { status: 204 });
	} catch (error) {
		return Response.json(
			{ error: error instanceof Error ? error.message : "Study Library transfer failed." },
			{ status: getBackupHttpStatus(error, 400) },
		);
	}
}
