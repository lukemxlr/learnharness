import { NextResponse } from "next/server";
import { isValidBackupId, parseBackupSections, type BackupRestoreMode } from "@/src/core";
import { assertProfileReady, getBackupHttpStatus, reloadPluginsAfterDataChange, restoreBackupSnapshotV2Async } from "@/src/server";

export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
	const { id } = await context.params;
	if (!isValidBackupId(id)) {
		return NextResponse.json({ error: "Invalid backup ID." }, { status: 400 });
	}
	let mode: BackupRestoreMode = "replace";
	let dryRun = false;
	try {
		const raw = await request.text();
		const body = (raw ? JSON.parse(raw) : {}) as { mode?: unknown; dryRun?: unknown; sections?: unknown };
		const sections = parseBackupSections(body?.sections);
		if (sections && (body.mode !== "merge" || typeof body.dryRun !== "boolean")) {
			throw new TypeError("Selective restore requires merge mode and an explicit preview or apply choice.");
		}
		if (body?.mode === "merge" || body?.mode === "replace") mode = body.mode;
		if (typeof body?.dryRun === "boolean") dryRun = body.dryRun;
		assertProfileReady();
		const result = await restoreBackupSnapshotV2Async({
			sections,
			id,
			mode,
			dryRun,
			postCommitReload: dryRun ? undefined : reloadPluginsAfterDataChange,
		});
		return NextResponse.json(result);
	} catch (err) {
		return NextResponse.json(
			{ error: err instanceof Error ? err.message : "Backup restore failed." },
			{ status: getBackupHttpStatus(err, 400) },
		);
	}
}
