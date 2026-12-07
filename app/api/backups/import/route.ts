import { NextResponse } from "next/server";
import type { BackupRestoreMode } from "@/src/core";
import {
	assertProfileReady,
	getBackupHttpStatus,
	importArchiveTransferV2Async,
	importBackupArchiveV2Async,
	importChunkedProfileV2Async,
	reloadPluginsAfterDataChange,
} from "@/src/server";
import { FormBodyLimitError, readBoundedFormData } from "@/lib/bounded-form-data";

export const dynamic = "force-dynamic";

const MAX_UPLOAD_BYTES = 64 * 1024 * 1024; // 64 MiB for single-file archive upload

export async function POST(request: Request) {
	const contentType = request.headers.get("content-type") ?? "";
	try {
		assertProfileReady();
		if (contentType.includes("multipart/form-data")) {
			const form = await readBoundedFormData(request, MAX_UPLOAD_BYTES + 1024 * 1024, request.signal);
			const file = form.get("file");
			if (!(file instanceof File)) {
				return NextResponse.json({ error: "Missing backup archive file." }, { status: 400 });
			}
			if (file.size <= 0 || file.size > MAX_UPLOAD_BYTES) {
				return NextResponse.json(
					{ error: `Backup archive must be between 1 byte and ${Math.round(MAX_UPLOAD_BYTES / (1024 * 1024))} MiB.` },
					{ status: 413 },
				);
			}
			const rawMode = form.get("mode");
			const mode: BackupRestoreMode = rawMode === "replace" ? "replace" : "merge";
			const dryRun = form.get("dryRun") === "true" || form.get("dryRun") === "1";
			const bytes = Buffer.from(await file.arrayBuffer());
			const result = await importBackupArchiveV2Async({
				source: bytes,
				mode,
				dryRun,
				postCommitReload: dryRun ? undefined : reloadPluginsAfterDataChange,
			});
			return NextResponse.json(result);
		}

		const body = (await request.json()) as {
			files?: Array<{ path: string; contentBase64: string }>;
			mode?: unknown;
			dryRun?: unknown;
			libraryTransferId?: unknown;
			archiveTransferId?: unknown;
			partCount?: unknown;
			archiveSha256?: unknown;
		};
		const mode: BackupRestoreMode = body?.mode === "replace" ? "replace" : "merge";
		const dryRun = body?.dryRun === true;
		const postCommitReload = dryRun ? undefined : reloadPluginsAfterDataChange;
		if (typeof body?.archiveTransferId === "string" && typeof body.partCount === "number") {
			if (body.archiveSha256 !== undefined && typeof body.archiveSha256 !== "string") {
				return NextResponse.json({ error: "Invalid backup transfer checksum." }, { status: 400 });
			}
			const result = await importArchiveTransferV2Async({
				archiveTransferId: body.archiveTransferId,
				partCount: body.partCount,
				expectedArchiveSha256: typeof body.archiveSha256 === "string" ? body.archiveSha256 : undefined,
				mode,
				dryRun,
				postCommitReload,
			});
			return NextResponse.json(result);
		}
		if (!Array.isArray(body?.files)) {
			return NextResponse.json({ error: "Expected multipart backup file or JSON { files: [...] } payload." }, { status: 400 });
		}
		const result = await importChunkedProfileV2Async({
			files: body.files,
			mode,
			dryRun,
			libraryTransferId: typeof body.libraryTransferId === "string" ? body.libraryTransferId : undefined,
			postCommitReload,
		});
		return NextResponse.json(result);
	} catch (err) {
		return NextResponse.json(
			{ error: err instanceof Error ? err.message : "Backup import failed." },
			{ status: err instanceof FormBodyLimitError ? 413 : getBackupHttpStatus(err, 400) },
		);
	}
}
