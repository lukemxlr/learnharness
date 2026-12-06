import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextResponse } from "next/server";
import type { BackupRestoreMode } from "@/src/core";
import {
	BackupConflictError,
	assembleBackupTransferToFile,
	importBackupArchiveAsync,
	importChunkedProfile,
	readLibraryTransfer,
	reloadPluginsAfterDataChange,
	assertNoActiveWorkForRestore,
} from "@/src/server";
import { FormBodyLimitError, readBoundedFormData } from "@/lib/bounded-form-data";

export const dynamic = "force-dynamic";

const MAX_UPLOAD_BYTES = 64 * 1024 * 1024; // 64 MiB for single-file archive upload

export async function POST(request: Request) {
	const contentType = request.headers.get("content-type") ?? "";
	try {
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
			const result = await importBackupArchiveAsync({ source: bytes, mode, dryRun });
			if (!dryRun) await reloadPluginsAfterDataChange();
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
		if (typeof body?.archiveTransferId === "string" && typeof body.partCount === "number") {
			if (body.archiveSha256 !== undefined && typeof body.archiveSha256 !== "string") {
				return NextResponse.json({ error: "Invalid backup transfer checksum." }, { status: 400 });
			}
			const tmpArchive = path.join(os.tmpdir(), `lh-backup-import-${randomUUID()}.tar.gz`);
			try {
				await assembleBackupTransferToFile(body.archiveTransferId, body.partCount, tmpArchive, undefined, {
					expectedSha256: typeof body.archiveSha256 === "string" ? body.archiveSha256 : undefined,
				});
				const result = await importBackupArchiveAsync({ source: tmpArchive, mode, dryRun });
				if (!dryRun) await reloadPluginsAfterDataChange();
				return NextResponse.json(result);
			} finally {
				try { fs.rmSync(tmpArchive, { force: true }); } catch { /* ignore */ }
			}
		}
		if (!Array.isArray(body?.files)) {
			return NextResponse.json({ error: "Expected multipart backup file or JSON { files: [...] } payload." }, { status: 400 });
		}
		if (!dryRun) assertNoActiveWorkForRestore();
		const libraryFiles = typeof body.libraryTransferId === "string" ? readLibraryTransfer(body.libraryTransferId) : undefined;
		const result = importChunkedProfile({ files: body.files, mode, dryRun, libraryFiles });
		if (!dryRun) await reloadPluginsAfterDataChange();
		return NextResponse.json(result);
	} catch (err) {
		return NextResponse.json(
			{ error: err instanceof Error ? err.message : "Backup import failed." },
			{ status: err instanceof FormBodyLimitError ? 413 : err instanceof BackupConflictError ? 409 : 400 },
		);
	}
}
