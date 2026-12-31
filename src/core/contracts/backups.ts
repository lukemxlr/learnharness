/**
 * Backup, Restore, and In-App Migration Contracts (Zone-3 pure, browser-safe).
 */

export type BackupReason = "manual" | "pre-migration" | "pre-restore" | "scheduled" | "pre-update";
export type BackupFrequency = "off" | "daily" | "weekly" | "monthly";
export interface BackupPlan {
	frequency: BackupFrequency;
	keep: number;
	includeLibrary: boolean;
	next: string | null;
	last?: string;
	error?: string;
	updateError?: string;
}
export type BackupRestoreMode = "merge" | "replace";
export type BackupSection = "learning" | "library" | "templates";

export function parseBackupSections(value: unknown): BackupSection[] | undefined {
	if (value === undefined) return;
	if (!Array.isArray(value) || !value.length || value.length > 3 || new Set(value).size !== value.length ||
		!value.every(item => item === "learning" || item === "library" || item === "templates")) {
		throw new TypeError("Invalid backup selection.");
	}
	return value;
}

export interface BackupCounts {
	chats: number;
	attachments: number;
	graphNodes: number;
	graphChains: number;
	jobs: number;
	prompts: number;
	themes: number;
	flashcards: number;
	/** M1–M5 durable counts (optional for backwards compatibility with older backup manifests). */
	competencies?: number;
	evidenceEntries?: number;
	goals?: number;
	examSims?: number;
	libraryFiles?: number;
	libraryFolders?: number;
	libraryBytes?: number;
	coreBytes?: number;
}

export interface BackupSnapshotMeta {
	id: string;
	createdAt: string;
	reason: BackupReason;
	label?: string;
	sizeBytes: number;
	counts: BackupCounts;
	fileCount: number;
	includesLibrary?: boolean;
}

export interface BackupFolderStatus {
	name: string;
	last?: string;
	failedIds: string[];
	invalid?: boolean;
}

export interface BackupListResponse {
	folder?: BackupFolderStatus;
	plan?: BackupPlan;
	privacy?: {
		dataDir: string;
		backupDir: string;
		tutor: string | null;
		sharing: boolean;
		exclusions: number;
		profileUpdatedAt: string | null;
	};
	current: BackupCounts;
	backups: BackupSnapshotMeta[];
}

export interface BackupImportPreview {
	dryRun: boolean;
	mode: BackupRestoreMode;
	safetyBackup?: BackupSnapshotMeta;
	counts: BackupCounts;
	chatsCreated: number;
	chatsUpdated: number;
	chatsSkipped: number;
	attachmentsIngested: number;
	graphNodesAdded: number;
	graphChainsAdded: number;
	flashcardsRestored: number;
	bytesWritten: number;
	warnings: string[];
	/** Present when the restore committed but the post-commit plugin reload failed (non-fatal). */
	pluginReloadError?: string;
}

export interface LocalMigrationSummary {
	hasData: boolean;
	counts: BackupCounts;
}

export interface LocalMigrationResult {
	ok: boolean;
	dryRun?: boolean;
	preview?: BackupImportPreview;
	localBackupPath?: string;
	uploadedAttachments?: number;
	skippedAttachments?: number;
	error?: string;
}

export const BACKUP_ARCHIVE_FORMAT_VERSION = 1 as const;
export const SAFE_BACKUP_ID_RE = /^[A-Za-z0-9_-]{4,80}$/;

export function isValidBackupId(id: unknown): id is string {
	return typeof id === "string" && SAFE_BACKUP_ID_RE.test(id);
}
