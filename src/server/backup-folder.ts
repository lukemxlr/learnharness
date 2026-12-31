import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { PATHS } from "../../config.ts";
import { isValidBackupId, type BackupFolderStatus } from "../core/contracts/backups.ts";
import { writeFileAtomicSync } from "../store/atomic-write.ts";
import { assertProfileWritable } from "../store/sqlite/profile-lock.ts";
import { BACKUPS_SUBDIR } from "./backup-recovery-v2.ts";
import { importBackupArchiveV2Async } from "./backups-v2.ts";

type Destination = { folder: string; identity: string; last?: string; failedIds: string[] };
const config = (dir: string) => path.join(/* turbopackIgnore: true */ dir, BACKUPS_SUBDIR, "folder.json");

function read(dir: string): Destination | undefined {
	try {
		const value = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ config(dir), "utf8"));
		if (value === null) return;
		if (!path.isAbsolute(value.folder) || typeof value.identity !== "string" ||
			!Array.isArray(value.failedIds) || !value.failedIds.every(isValidBackupId)) throw new Error("Invalid folder");
		return value;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
}

function save(dir: string, value: Destination | null) {
	assertProfileWritable(dir);
	fs.mkdirSync(/* turbopackIgnore: true */ path.dirname(config(dir)), { recursive: true, mode: 0o700 });
	writeFileAtomicSync(config(dir), JSON.stringify(value), { mode: 0o600 });
}

function identify(folder: string, dir: string) {
	const stat = fs.lstatSync(/* turbopackIgnore: true */ folder, { bigint: true });
	const relative = path.relative(fs.realpathSync(/* turbopackIgnore: true */ dir), folder);
	if (!stat.isDirectory() || fs.realpathSync(/* turbopackIgnore: true */ folder) !== folder ||
		!(path.isAbsolute(relative) || relative === ".." || relative.startsWith(".." + path.sep))) {
		throw new Error("Choose an existing folder outside the profile.");
	}
	return String(stat.dev) + ":" + String(stat.ino);
}

export function configureFolder(folder: string | null, dir: string) {
	if (folder === null) return save(dir, null);
	if (!path.isAbsolute(folder)) throw new TypeError("Expected an absolute path");
	const canonical = fs.realpathSync(/* turbopackIgnore: true */ folder);
	const identity = identify(canonical, dir);
	fs.accessSync(/* turbopackIgnore: true */ canonical, fs.constants.W_OK);
	save(dir, { folder: canonical, identity, failedIds: folderStatus(dir)?.failedIds ?? [] });
}

export function folderStatus(dir = PATHS.data): BackupFolderStatus | undefined {
	try {
		const target = read(dir);
		if (target) return { name: path.basename(target.folder) || target.folder, last: target.last, failedIds: target.failedIds };
	} catch {
		return { name: "", invalid: true, failedIds: [] };
	}
}

async function digest(file: string) {
	const hash = createHash("sha256");
	for await (const chunk of fs.createReadStream(/* turbopackIgnore: true */ file)) hash.update(chunk);
	return hash.digest("hex");
}

// Synchronous read-modify-write before queue admission, so shutdown cannot lose waiting copies.
export function registerFolderCopy(id: string, dir: string) {
	const target = read(dir);
	if (!target) return false;
	if (!isValidBackupId(id) || !/^(manual|scheduled|pre-update)_/.test(id)) throw new Error("Invalid archive");
	const failedIds = target.failedIds.filter(other => other !== id &&
		fs.existsSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ dir, BACKUPS_SUBDIR, other + ".tar.gz")));
	save(dir, { ...target, failedIds: [...failedIds, id] });
	return true;
}

export async function copyToFolder(id: string, dir: string) {
	const target = read(dir);
	if (!target?.failedIds.includes(id) || !isValidBackupId(id) || !/^(manual|scheduled|pre-update)_/.test(id)) {
		throw new Error("No matching folder copy");
	}
	const { folder, identity } = target;
	const check = () => {
		if (identify(folder, dir) !== identity) throw new Error("Choose the folder again.");
	};
	const source = path.join(/* turbopackIgnore: true */ dir, BACKUPS_SUBDIR, id + ".tar.gz");
	const base = path.join(/* turbopackIgnore: true */ folder, "learnharness-" + id + "-" + randomUUID());
	const partial = base + ".partial";
	let staged = false;
	try {
		check();
		const info = fs.lstatSync(/* turbopackIgnore: true */ source);
		const disk = fs.statfsSync(/* turbopackIgnore: true */ folder);
		if (!info.isFile() || disk.bavail * disk.bsize < info.size) throw new Error("Archive or space unavailable");
		await fs.promises.copyFile(source, partial, fs.constants.COPYFILE_EXCL);
		staged = true;
		if (await digest(source) !== await digest(partial)) throw new Error("Incomplete copy");
		await importBackupArchiveV2Async({ source: partial, dataDir: dir, mode: "replace", dryRun: true });
		check();
		fs.renameSync(/* turbopackIgnore: true */ partial, base + ".tar.gz");
		staged = false;
		// Other archives may have joined the queue during this copy.
		const current = read(dir);
		if (current) save(dir, { ...current, last: new Date().toISOString(), failedIds: current.failedIds.filter(other => other !== id) });
	} finally {
		if (staged) {
			check();
			fs.rmSync(/* turbopackIgnore: true */ partial, { force: true });
		}
	}
}
