import fs from "node:fs";
import path from "node:path";
import { isValidBackupId, type BackupSnapshotMeta } from "../core/contracts/backups.ts";
import { BACKUPS_SUBDIR } from "./backup-recovery-v2.ts";

export function hadLibraryBackup(dataDir: string): boolean {
	const dir = path.join(/* turbopackIgnore: true */ dataDir, BACKUPS_SUBDIR);
	const previous = listBackupSnapshotsInDir(dir).find(m =>
		m.includesLibrary && (m.reason === "scheduled" || m.reason === "pre-update"));
	return (previous?.counts.libraryFiles ?? 0) > 0 || (previous?.counts.libraryFolders ?? 0) > 0;
}

export function listBackupSnapshotsInDir(dir: string): BackupSnapshotMeta[] {
	if (!fs.existsSync(/* turbopackIgnore: true */ dir)) return [];
	const items: BackupSnapshotMeta[] = [];
	for (const d of fs.readdirSync(/* turbopackIgnore: true */ dir, { withFileTypes: true })) {
		if (!d.isFile() || !d.name.endsWith(".meta.json")) continue;
		const id = d.name.slice(0, -".meta.json".length);
		if (!isValidBackupId(id)) continue;
		const archivePath = path.join(/* turbopackIgnore: true */ dir, `${id}.tar.gz`);
		if (!fs.existsSync(/* turbopackIgnore: true */ archivePath)) continue;
		try {
			const parsed = JSON.parse(
				fs.readFileSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ dir, d.name), "utf8"),
			) as BackupSnapshotMeta;
			if (parsed && parsed.id === id && typeof parsed.createdAt === "string") items.push(parsed);
		} catch {
			/* ignore corrupt metadata */
		}
	}
	items.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
	return items;
}
