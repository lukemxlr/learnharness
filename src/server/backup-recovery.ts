import fs from "node:fs";
import path from "node:path";
import { renameRetryingSync } from "../store/atomic-write.ts";

export const MANAGED_TOP_DIRS = new Set([
	"chats",
	"jobs",
	"graph",
	"prompts",
	"themes",
	"attachments",
	"core-plugin-data",
	"learner",
	"goals",
	"exams-sim",
]);
export const MANAGED_TOP_FILES = new Set(["settings.json", "plugins-state.json"]);
export const RESTORE_TARGETS = [...MANAGED_TOP_DIRS, ...MANAGED_TOP_FILES, "activity-index.json", "library"];
const RESTORE_ROLLBACK_RE = /^\.restore-rollback-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;

export function rollBackReplace(targetDir: string, rollbackDir: string, journalPath: string): void {
	const journal = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ journalPath, "utf8"));
	if (
		!Array.isArray(journal?.targets) || !Array.isArray(journal?.originals) ||
		!journal.targets.every((item: unknown) => typeof item === "string" && RESTORE_TARGETS.includes(item)) ||
		!journal.originals.every((item: unknown) => journal.targets.includes(item))
	) {
		throw new Error("Invalid backup restore journal.");
	}
	const originals = new Set(journal.originals);
	for (const item of journal.targets as string[]) {
		const live = path.join(/* turbopackIgnore: true */ targetDir, item);
		const saved = path.join(/* turbopackIgnore: true */ rollbackDir, item);
		const hasSaved = fs.lstatSync(/* turbopackIgnore: true */ saved, { throwIfNoEntry: false }) !== undefined;
		// An original with no saved copy was either never moved or already recovered.
		if (originals.has(item) && !hasSaved) {
			if (!fs.lstatSync(/* turbopackIgnore: true */ live, { throwIfNoEntry: false })) {
				throw new Error(`Backup rollback could not locate the original ${item}.`);
			}
			continue;
		}
		fs.rmSync(/* turbopackIgnore: true */ live, { recursive: true, force: true });
		if (hasSaved) renameRetryingSync(/* turbopackIgnore: true */ saved, /* turbopackIgnore: true */ live, false);
	}
	fs.unlinkSync(/* turbopackIgnore: true */ journalPath);
}

export function recoverInterruptedBackupRestore(targetDir: string): void {
	if (!fs.existsSync(/* turbopackIgnore: true */ targetDir)) return;
	for (const entry of fs.readdirSync(/* turbopackIgnore: true */ targetDir, { withFileTypes: true })) {
		const match = RESTORE_ROLLBACK_RE.exec(entry.name);
		if (!match || !entry.isDirectory()) continue;
		const rollbackDir = path.join(/* turbopackIgnore: true */ targetDir, entry.name);
		const journalPath = path.join(/* turbopackIgnore: true */ rollbackDir, ".replace-journal.json");
		if (!fs.existsSync(/* turbopackIgnore: true */ journalPath)) continue;
		const stageDir = path.join(/* turbopackIgnore: true */ targetDir, `.restore-stage-${match[1]}`);
		rollBackReplace(targetDir, rollbackDir, journalPath);
		fs.rmSync(/* turbopackIgnore: true */ rollbackDir, { recursive: true, force: true });
		fs.rmSync(/* turbopackIgnore: true */ stageDir, { recursive: true, force: true });
	}
}
