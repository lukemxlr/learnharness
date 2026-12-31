import fs from "node:fs";
import path from "node:path";
import { PATHS } from "../../config.ts";
import { configureFolder, copyToFolder, folderStatus } from "./backup-folder.ts";
export { folderStatus };
import type { BackupPlan, BackupFrequency } from "../core/contracts/backups.ts";
import { writeFileAtomicSync } from "../store/atomic-write.ts";
import { assertProfileWritable } from "../store/sqlite/profile-lock.ts";
import { BACKUPS_SUBDIR } from "./backup-recovery-v2.ts";
import { createBackupSnapshotV2Async, verifyAndRotateAutomaticBackup } from "./backups-v2.ts";

// Profile-local policy lives beside the archives, outside the restored payload.
const file = (dir: string) => path.join(/* turbopackIgnore: true */ dir, BACKUPS_SUBDIR, "schedule.json");
const runtime = globalThis as typeof globalThis & {
	__lhBackupQueue?: Map<string, Promise<unknown>>;
	__lhBackupTimer?: NodeJS.Timeout;
	__lhBackupFailures?: Map<string, string>;
};
const queue = (runtime.__lhBackupQueue ??= new Map<string, Promise<unknown>>());
const failures = (runtime.__lhBackupFailures ??= new Map<string, string>());
function serial<T>(dir: string, work: () => Promise<T>): Promise<T> {
	const last = queue.get(dir) ?? Promise.resolve();
	const result = last.then(work, work);
	queue.set(dir, result);
	const done = () => {
		if (queue.get(dir) === result) queue.delete(dir);
	};
	void result.then(done, done);
	return result;
}

export function nextBackup(frequency: BackupFrequency, now: Date): string | null {
	if (frequency === "off") return null;
	const next = new Date(now);
	next.setHours(0, 0, 0, 0);
	if (frequency === "monthly") {
		const last = new Date(now.getFullYear(), now.getMonth() + 2, 0).getDate();
		next.setMonth(now.getMonth() + 1, Math.min(last, now.getDate()));
	} else next.setDate(next.getDate() + (frequency === "daily" ? 1 : 7));
	return next.toISOString();
}
function valid(value: BackupPlan) {
	return (
		value &&
		["off", "daily", "weekly", "monthly"].includes(value.frequency) &&
		Number.isInteger(value.keep) &&
		value.keep >= 1 &&
		value.keep <= 100 &&
		typeof value.includeLibrary === "boolean"
	);
}
function store(dir: string, plan: BackupPlan) {
	assertProfileWritable(dir);
	fs.mkdirSync(/* turbopackIgnore: true */ path.dirname(file(dir)), { recursive: true, mode: 0o700 });
	writeFileAtomicSync(file(dir), JSON.stringify(plan), { mode: 0o600 });
	failures.delete(dir);
}
function load(dir: string, now: Date): BackupPlan {
	try {
		const plan = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ file(dir), "utf8")) as BackupPlan;
		if (
			!valid(plan) ||
			(plan.frequency === "off" ? plan.next !== null : !plan.next || !Number.isFinite(Date.parse(plan.next)))
		)
			throw new Error("Invalid backup schedule");
		return plan;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		return { frequency: "daily", keep: 7, includeLibrary: false, next: nextBackup("daily", now) };
	}
}
export function backupPlan(dir = PATHS.data): BackupPlan {
	try {
		const plan = load(dir, new Date());
		return failures.has(dir) ? { ...plan, error: failures.get(dir) } : plan;
	} catch {
		return {
			frequency: "off",
			next: null,
			keep: 7,
			includeLibrary: false,
			error: "Cannot read schedule. Save new settings to repair it.",
		};
	}
}
export function saveBackupPlan(raw: unknown, dir = PATHS.data, now = new Date()) {
	return serial(dir, async () => {
		const value = raw as BackupPlan;
		if (!valid(value)) throw new TypeError("Invalid backup schedule");
		const previous = backupPlan(dir);
		const { frequency, keep, includeLibrary } = value;
		const plan: BackupPlan = {
			frequency,
			keep,
			includeLibrary,
			last: previous.last,
			error: previous.error,
			updateError: previous.updateError,
			next:
				frequency === previous.frequency && fs.existsSync(/* turbopackIgnore: true */ file(dir))
					? previous.next
					: nextBackup(frequency, now),
		};
		store(dir, plan);
		return plan;
	});
}
export function setBackupFolder(folder: string | null, dir = PATHS.data) {
	return serial("folder:" + dir, async () => configureFolder(folder, dir));
}

export function retryFolderCopy(id: string, dir = PATHS.data) {
	return serial("folder:" + dir, async () => {
		if (!id || !folderStatus(dir)?.failedIds.includes(id)) throw new TypeError("No matching failed copy");
		await copyToFolder(id, dir);
	});
}

async function optionalCopy(id: string, dir: string) {
	// A second destination must never invalidate a committed local backup.
	await copyToFolder(id, dir).catch(() => console.warn("[backup] Folder copy failed."));
}

export function queueFolderCopy(id: string, dir = PATHS.data) {
	return serial("folder:" + dir, () => optionalCopy(id, dir));
}

export async function runBackupPlan(trigger: "timer" | "retry" | "pre-update", dir = PATHS.data, now = new Date(), localReady?: () => void) {
	const backup = await serial(dir, async () => {
		let plan: BackupPlan | undefined;
		const update = trigger === "pre-update";
		try {
			plan = load(dir, now);
			if (trigger === "timer" && (!plan.next || Date.parse(plan.next) > now.getTime())) {
				if (!fs.existsSync(/* turbopackIgnore: true */ file(dir))) store(dir, plan);
				return null;
			}
			const result = await createBackupSnapshotV2Async({
				dataDir: dir,
				now,
				reason: update ? "pre-update" : "scheduled",
				includeLibrary: plan.includeLibrary,
			});
			await verifyAndRotateAutomaticBackup(dir, result.id, plan.keep);
			if (update) delete plan.updateError;
			else {
				plan.last = result.createdAt;
				plan.next = nextBackup(plan.frequency, now);
				delete plan.error;
			}
			store(dir, plan);
			return result;
		} catch (error) {
			const message =
				(error as NodeJS.ErrnoException).code === "ENOSPC"
					? "Insufficient disk space. Free space and retry."
					: "Backup failed. Check storage and retry.";
			if (plan) {
				if (update) plan.updateError = message;
				else plan.error = message;
				try {
					store(dir, plan);
				} catch {
					failures.set(dir, message);
				}
			}
			throw error;
		}
	});
	if (backup) {
		localReady?.();
		await queueFolderCopy(backup.id, dir);
	}
	return backup;
}

export function startBackupPlan() {
	if (runtime.__lhBackupTimer) return;
	const tick = () => {
		void runBackupPlan("timer").catch(() => console.warn("[backup] Scheduled backup unavailable."));
	};
	runtime.__lhBackupTimer = setInterval(tick, 15 * 60 * 1000);
	runtime.__lhBackupTimer.unref();
	process.on("message", (msg: unknown) => {
		const request = msg as { type?: string; id?: number; folder?: unknown } | null;
		if (request?.type === "lh:backup-folder" && Number.isSafeInteger(request.id)) {
			const reply = (ok: boolean) => {
				if (process.connected) process.send?.({ type: "lh:folder-result", id: request.id, ok }, () => {});
			};
			if (request.folder !== null && typeof request.folder !== "string") return reply(false);
			void setBackupFolder(request.folder).then(() => reply(true), () => reply(false));
			return;
		}
		if (request?.type !== "lh:backup-before-update" || !Number.isSafeInteger(request.id)) return;
		const reply = (ok: boolean) => {
			if (process.connected) process.send?.({ type: "lh:backup-result", id: request.id, ok }, () => {});
		};
		void runBackupPlan("pre-update", PATHS.data, new Date(), () => {
			if (process.connected) process.send?.({ type: "lh:backup-local-ready", id: request.id }, () => {});
		}).then(
			() => reply(true),
			() => reply(false),
		);
	});
	tick();
}
