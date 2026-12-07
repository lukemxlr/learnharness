import { NextResponse } from "next/server";
import { isValidBackupId } from "@/src/core";
import { deleteBackupSnapshotV2, getBackupHttpStatus, openBackupArchiveStreamV2 } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
	const { id } = await context.params;
	if (!isValidBackupId(id)) {
		return NextResponse.json({ error: "Invalid backup ID." }, { status: 400 });
	}
	try {
		const loaded = await openBackupArchiveStreamV2(id);
		if (!loaded) {
			return NextResponse.json({ error: "Backup not found." }, { status: 404 });
		}
		return new NextResponse(loaded.stream, {
			status: 200,
			headers: {
				"Content-Type": "application/gzip",
				"Content-Disposition": `attachment; filename="learnharness-${id}.tar.gz"`,
				"Content-Length": String(loaded.sizeBytes),
				"Cache-Control": "private, no-store",
				"X-Content-Type-Options": "nosniff",
			},
		});
	} catch (err) {
		return NextResponse.json(
			{ error: err instanceof Error ? err.message : "Could not read backup." },
			{ status: getBackupHttpStatus(err, 500) },
		);
	}
}

export async function DELETE(_request: Request, context: { params: Promise<{ id: string }> }) {
	const { id } = await context.params;
	if (!isValidBackupId(id)) {
		return NextResponse.json({ error: "Invalid backup ID." }, { status: 400 });
	}
	try {
		const deleted = await deleteBackupSnapshotV2(id);
		if (!deleted) {
			return NextResponse.json({ error: "Backup not found." }, { status: 404 });
		}
		return NextResponse.json({ ok: true, id });
	} catch (err) {
		return NextResponse.json(
			{ error: err instanceof Error ? err.message : "Could not delete backup." },
			{ status: getBackupHttpStatus(err, 500) },
		);
	}
}
