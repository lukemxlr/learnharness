import { NextResponse } from "next/server";
import {
	assertProfileAdmitsOperation,
	createBackupSnapshotV2Async,
	getBackupHttpStatus,
	inspectDataDirCountsV2,
	listBackupSnapshotsV2,
	privacySummary,
	backupPlan,
	saveBackupPlan,
	runBackupPlan,
	folderStatus,
	retryFolderCopy,
	manualFolderCopy,
} from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET() {
	try {
		const current = inspectDataDirCountsV2();
		const backups = listBackupSnapshotsV2();
		return NextResponse.json(
			{ current, backups, privacy: privacySummary(), plan: backupPlan(), folder: folderStatus() },
			{ headers: { "Cache-Control": "no-store" } },
		);
	} catch (err) {
		return NextResponse.json(
			{ error: err instanceof Error ? err.message : "Could not list backups." },
			{ status: getBackupHttpStatus(err, 500) },
		);
	}
}

export async function PUT(request: Request) {
	try {
		assertProfileAdmitsOperation();
		const body = await request.json().catch(() => null);
		if (body?.action === "retry-copy") {
			await retryFolderCopy(body.id);
			return NextResponse.json({ copied: true });
		}
		if (body?.action === "run") return NextResponse.json({ backup: await runBackupPlan("retry") });
		return NextResponse.json({ plan: await saveBackupPlan(body) });
	} catch (error) {
		return NextResponse.json(
			{
				error:
					error instanceof TypeError ? "Invalid backup schedule." : "Backup operation failed. Check storage and retry.",
			},
			{ status: error instanceof TypeError ? 400 : getBackupHttpStatus(error, 500) },
		);
	}
}

export async function POST(request: Request) {
	try {
		assertProfileAdmitsOperation();
		let label: string | undefined;
		let includeLibrary = true;
		try {
			const body = (await request.json()) as { label?: unknown; includeLibrary?: unknown };
			includeLibrary = body?.includeLibrary !== false;
			if (typeof body?.label === "string" && body.label.trim().length > 0) {
				label = body.label.trim().slice(0, 120);
			}
		} catch {
			/* optional JSON body */
		}
		const backup = await createBackupSnapshotV2Async({ reason: "manual", label, includeLibrary });
		await manualFolderCopy(backup.id);
		return NextResponse.json({ backup }, { status: 201 });
	} catch (err) {
		return NextResponse.json(
			{ error: err instanceof Error ? err.message : "Could not create backup." },
			{ status: getBackupHttpStatus(err, 500) },
		);
	}
}
