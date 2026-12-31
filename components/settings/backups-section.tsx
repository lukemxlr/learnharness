"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { DownloadIcon, HardDriveUploadIcon, RotateCcwIcon, ShieldCheckIcon, Trash2Icon, UploadIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SettingsRow } from "./controls.tsx";
import { ProfileSwitch } from "./profile-switch.tsx";
import {
	randomUuid,
	type BackupCounts,
	type BackupImportPreview,
	type BackupListResponse,
	type BackupRestoreMode,
	type BackupSection,
	type BackupSnapshotMeta,
	type LocalMigrationResult,
	type LocalMigrationSummary,
} from "@/src/core";

function formatBytes(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes < 1024) return `${Math.max(0, Math.round(bytes || 0))} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatCounts(c?: BackupCounts | null): string {
	if (!c) return "";
	const parts = [`${c.chats ?? 0} chats`, `${c.graphNodes ?? 0} graph nodes`];
	if ((c.attachments ?? 0) > 0) parts.push(`${c.attachments} attachments`);
	if ((c.flashcards ?? 0) > 0) parts.push(`${c.flashcards} flashcards`);
	if (c.prompts) parts.push(`${c.prompts} prompts`);
	if (c.themes) parts.push(`${c.themes} themes`);
	if (c.libraryFiles !== undefined) parts.push(`Study Library: ${c.libraryFiles} files (${formatBytes(c.libraryBytes ?? 0)})`);
	return parts.join(" · ");
}

function formatReason(reason: BackupSnapshotMeta["reason"]): string {
	if (reason === "scheduled") return "Scheduled backup";
	if (reason === "pre-update") return "Before desktop update";
	if (reason === "pre-migration") return "Auto backup (pre-migration)";
	if (reason === "pre-restore") return "Auto backup (pre-restore)";
	return "Manual backup";
}

function formatTimestamp(iso: string): string {
	const ms = Date.parse(iso);
	if (!Number.isFinite(ms)) return iso;
	return new Date(ms).toLocaleString();
}

type RestoreChoice = BackupRestoreMode | BackupSection;
function restoreOptions(choice: RestoreChoice) {
	return choice === "merge" || choice === "replace" ? { mode: choice } : { mode: "merge", sections: [choice] };
}

function RestorePicker({ choice, disabled, onChange, preview }: {
	choice: RestoreChoice;
	disabled: boolean;
	onChange: (choice: RestoreChoice) => void;
	preview: BackupImportPreview | null;
}) {
	return <div className="w-full space-y-2 py-2">
		<label className="flex flex-wrap items-center gap-2">Restore scope
			<select className="min-h-11 max-w-full rounded-lg border bg-background px-2" value={choice}
				disabled={disabled} onChange={event => onChange(event.target.value as RestoreChoice)}>
				<option value="merge">Merge entire backup</option>
				<option value="learning">Learning data and linked materials</option>
				<option value="library">Study Library only</option>
				<option value="templates">Prompts and themes only</option>
				<option value="replace">Full replace (exact restore)</option>
			</select>
		</label>
		<p className="text-muted-foreground">{choice === "replace"
			? "Replaces the current profile. A safety backup is saved first."
			: "Merge keeps newer chats and existing prompts and themes. A safety backup is saved first."}</p>
		{preview && <div role="status" className="space-y-1">
			<p>Selected contents · {choice === "templates" ? `${preview.counts.prompts} prompts, ${preview.counts.themes} themes`
				: choice === "library" ? `${preview.counts.libraryFolders ?? 0} folders, ${preview.counts.libraryFiles ?? 0} files (${formatBytes(preview.counts.libraryBytes ?? 0)})`
				: formatCounts(preview.counts)}</p>
			{preview.warnings.map(w => <p key={w}>{w}</p>)}
		</div>}
	</div>;
}

export function BackupsAndMigrationSection() {
	const [data, setData] = useState<BackupListResponse | null>(null);
	const [loading, setLoading] = useState(true);
	const [busy, setBusy] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [notice, setNotice] = useState<string | null>(null);
	const [includeLibrary, setIncludeLibrary] = useState(true);

	// File restore state
	const fileInputRef = useRef<HTMLInputElement | null>(null);
	const stagedArchive = useRef<{ file: File; id: string; partCount: number } | null>(null);
	const [selectedFile, setSelectedFile] = useState<File | null>(null);
	const [restoreMode, setRestoreMode] = useState<RestoreChoice>("merge");
	const [snapshotChoice, setSnapshotChoice] = useState<RestoreChoice>("replace");
	const [snapshotPreview, setSnapshotPreview] = useState<BackupImportPreview | null>(null);
	const [filePreview, setFilePreview] = useState<BackupImportPreview | null>(null);

	// Snapshot restore & delete confirmation (mutually exclusive)
	const [confirmRestoreId, setConfirmRestoreId] = useState<string | null>(null);
	const [deleting, setDeleting] = useState<string | null>(null);
	const cancelDeleteRef = useRef<HTMLButtonElement | null>(null);
	const deleteTriggerRefs = useRef<Record<string, HTMLButtonElement | null>>({});

	useEffect(() => {
		if (deleting) cancelDeleteRef.current?.focus();
	}, [deleting]);

	// Local-to-server 1-click migration (only in Electron remote mode)
	const [localProfile, setLocalProfile] = useState<LocalMigrationSummary | null>(null);
	const [migrationPreview, setMigrationPreview] = useState<LocalMigrationResult | null>(null);

	const loadBackups = useCallback(async () => {
		try {
			const res = await fetch("/api/backups", { cache: "no-store" });
			if (!res.ok) throw new Error(`Could not load backups (${res.status})`);
			const next = (await res.json()) as Partial<BackupListResponse> | null;
			if (next && next.current && Array.isArray(next.backups)) {
				setData(next as BackupListResponse);
			}
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not load backups.");
		} finally {
			setLoading(false);
		}
	}, []);

	useEffect(() => {
		void loadBackups();
		if (window.lh?.isRemoteMode && typeof window.lh.inspectLocalProfile === "function") {
			void window.lh.inspectLocalProfile()
				.then((summary) => {
					if (summary?.hasData) setLocalProfile(summary);
				})
				.catch(() => {});
		}
	}, [loadBackups]);

	const handleCreateBackup = async (downloadAfter: boolean) => {
		setBusy("create");
		setError(null);
		setNotice(null);
		try {
			const res = await fetch("/api/backups", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ includeLibrary }),
			});
			const body = (await res.json()) as { backup?: BackupSnapshotMeta; error?: string };
			if (!res.ok || !body.backup) throw new Error(body.error || "Could not create backup.");
			await loadBackups();
			setNotice(`Backup created (${formatCounts(body.backup.counts)}).`);
			if (downloadAfter) {
				const a = document.createElement("a");
				a.href = `/api/backups/${encodeURIComponent(body.backup.id)}`;
				a.download = `learnharness-${body.backup.id}.tar.gz`;
				document.body.appendChild(a);
				a.click();
				a.remove();
			}
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not create backup.");
		} finally {
			setBusy(null);
		}
	};

	const handleRestoreSnapshot = async (id: string, choice: RestoreChoice, dryRun: boolean) => {
		if (dryRun) {
			setSnapshotChoice(choice);
			setSnapshotPreview(null);
			setConfirmRestoreId(id);
		}
		setBusy(`restore:${id}`);
		setError(null);
		setNotice(null);
		try {
			const res = await fetch(`/api/backups/${encodeURIComponent(id)}/restore`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ ...restoreOptions(choice), dryRun }),
			});
			const body = (await res.json()) as BackupImportPreview & { error?: string };
			if (!res.ok) throw new Error(body.error || "Restore failed.");
			if (dryRun) return setSnapshotPreview(body);
			setConfirmRestoreId(null);
			await loadBackups();
			setNotice(
				`Restored snapshot (${formatCounts(body.counts)}). An automatic pre-restore safety backup was saved first. Reloading…`,
			);
			setTimeout(() => window.location.reload(), 1200);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Restore failed.");
		} finally {
			setBusy(null);
		}
	};

	const configureFolder = async (action: "choose" | "disable") => {
		setBusy("folder");
		setError(null);
		setNotice(null);
		try {
			if (!(await window.lh?.backupFolder?.[action]())) throw new Error();
		} catch {
			setError("Could not change the backup folder. Choose a writable folder outside the profile in the local desktop app.");
		} finally {
			await loadBackups();
			setBusy(null);
		}
	};

	const updatePlan = async (payload: object) => {
		setBusy("schedule");
		setError(null);
		setNotice(null);
		try {
			const response = await fetch("/api/backups", {
				method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
			});
			const result = await response.json();
			if (!response.ok) throw new Error(result.error);
			setNotice(result.copied ? "Copy saved locally." : result.backup ? "Automatic backup completed." : "Backup schedule saved.");
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not update backups.");
		} finally {
			await loadBackups();
			setBusy(null);
		}
	};

	const handleDeleteSnapshot = async (id: string) => {
		setBusy(`delete:${id}`);
		setError(null);
		try {
			const res = await fetch(`/api/backups/${encodeURIComponent(id)}`, { method: "DELETE" });
			if (!res.ok) throw new Error("Could not delete backup.");
			if (confirmRestoreId === id) setConfirmRestoreId(null);
			setDeleting(null);
			await loadBackups();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not delete backup.");
		} finally {
			setBusy(null);
		}
	};

	const clearStagedArchive = async () => {
		const staged = stagedArchive.current;
		stagedArchive.current = null;
		if (staged) await fetch(`/api/backups/import/library?id=${staged.id}`, { method: "DELETE" }).catch(() => undefined);
	};

	const stageArchive = async (file: File) => {
		if (stagedArchive.current?.file === file) return stagedArchive.current;
		await clearStagedArchive();
		const id = randomUuid();
		const endpoint = `/api/backups/import/library?id=${id}`;
		const partSize = 16 * 1024 * 1024;
		const partCount = Math.ceil(file.size / partSize);
		try {
			for (let index = 0; index < partCount; index++) {
				const form = new FormData();
				form.append("fileId", `part_${String(index).padStart(6, "0")}`);
				form.append("file", file.slice(index * partSize, (index + 1) * partSize), "backup-part");
				const response = await fetch(endpoint, { method: "PUT", body: form });
				if (!response.ok) {
					const body = await response.json().catch(() => null);
					throw new Error(body?.error ?? "Backup upload failed.");
				}
			}
			return stagedArchive.current = { file, id, partCount };
		} catch (error) {
			await fetch(endpoint, { method: "DELETE" }).catch(() => undefined);
			throw error;
		}
	};

	const runFileImport = async (file: File, choice: RestoreChoice, dryRun: boolean) => {
		const { mode, sections } = restoreOptions(choice);
		if (dryRun) {
			setRestoreMode(choice);
			setFilePreview(null);
		}
		setBusy(dryRun ? "preview-file" : "apply-file");
		setError(null);
		setNotice(null);
		try {
			let request: RequestInit;
			if (file.size > 64 * 1024 * 1024) {
				const { id, partCount } = await stageArchive(file);
				request = { method: "POST", headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ archiveTransferId: id, partCount, mode, dryRun, sections }) };
			} else {
				const form = new FormData();
				form.append("file", file);
				form.append("mode", mode);
				for (const section of sections ?? []) form.append("sections", section);
				form.append("dryRun", dryRun ? "true" : "false");
				request = { method: "POST", body: form };
			}
			const res = await fetch("/api/backups/import", request);
			const body = (await res.json()) as BackupImportPreview & { error?: string };
			if (!res.ok) throw new Error(body.error || "Backup import failed.");
			if (dryRun) {
				setFilePreview(body);
			} else {
				await clearStagedArchive();
				setSelectedFile(null);
				setFilePreview(null);
				await loadBackups();
				setNotice(
					`Backup ${mode === "replace" ? "restored" : "merged"} (${body.chatsCreated} new chats, ${body.chatsUpdated} updated, ${body.graphNodesAdded} graph nodes). Automatic safety backup saved. Reloading…`,
				);
				setTimeout(() => window.location.reload(), 1200);
			}
		} catch (err) {
			setError(err instanceof Error ? err.message : "Backup import failed.");
		} finally {
			setBusy(null);
		}
	};

	const handleFilePicked = async (file: File | null) => {
		await clearStagedArchive();
		setSelectedFile(file);
		setFilePreview(null);
		if (!file) return;
		await runFileImport(file, "merge", true);
	};

	const runLocalMigration = async (dryRun: boolean) => {
		if (!window.lh?.migrateLocalProfile) return;
		setBusy(dryRun ? "migrate-preview" : "migrate-apply");
		setError(null);
		setNotice(null);
		try {
			const result = await window.lh.migrateLocalProfile({ dryRun });
			if (!result.ok) {
				setError(result.error || "Local migration failed.");
				return;
			}
			if (dryRun) {
				setMigrationPreview(result);
			} else {
				setMigrationPreview(null);
				await loadBackups();
				const p = result.preview;
				setNotice(
					`Local data migrated (${p?.chatsCreated ?? 0} new chats, ${p?.chatsUpdated ?? 0} updated, ${p?.graphNodesAdded ?? 0} graph nodes, ${result.uploadedAttachments ?? 0} attachments). Automatic safety backups saved locally and on the server. Reloading…`,
				);
				setTimeout(() => window.location.reload(), 1400);
			}
		} catch (err) {
			setError(err instanceof Error ? err.message : "Local migration failed.");
		} finally {
			setBusy(null);
		}
	};

	return (
		<>
			<SettingsRow label="Privacy & data" testid="row-privacy" settingId="general.privacy"
				hint="Storage and sharing for this server profile">
				<div className="min-w-0 space-y-3 text-sm [overflow-wrap:anywhere]">
					{data?.privacy && <>
						<p>Profile folder <code>{data.privacy.dataDir}</code><br/>
							{formatCounts(data.current)} · {data.current.libraryBytes === undefined ? "Study Library size unavailable" : formatBytes((data.current.coreBytes ?? 0) + data.current.libraryBytes)}</p>
						<p>{data.backups.length} backups in <code>{data.privacy.backupDir}</code>
							{data.backups[0] && <> · Latest {formatTimestamp(data.backups[0].createdAt)}</>}</p>
						<p>Default tutor · {data.privacy.tutor ?? "Not configured"}<br/>
							Profile sharing {data.privacy.sharing ? "on" : "off"} · {data.privacy.exclusions} permanent exclusions
							{data.privacy.profileUpdatedAt && <> · Profile edited {formatTimestamp(data.privacy.profileUpdatedAt)}</>}</p>
					</>}
					<p>AI providers receive your messages and relevant context. Check sent profile fields in Study Progress for each chat. Review document access in the session library. Plugins may store data separately.</p>
					<div className="flex flex-wrap gap-x-4 underline">
						<a className="py-3" href="/private">Start private text session</a>
						<a className="py-3" href="/profile">Sharing &amp; profile deletion</a>
						<a className="py-3" href="/settings?section=keys">AI providers</a>
						<a className="py-3" href="/settings?section=core-plugins">Core plugins</a>
						<a className="py-3" href="/settings?target=plugins.community">Community plugins</a>
					</div>
					<p>Export with Backup &amp; download below. Backups can contain messages, profile versions and tutor request records. Deleting local data cannot recall provider copies or earlier exports.</p>
				</div>
			</SettingsRow>
			<ProfileSwitch disabled={!!busy} />
			{localProfile?.hasData && (
				<SettingsRow
					label="Migrate local data to server"
					hint={`Found local desktop data on this computer: ${formatCounts(localProfile.counts)}. Your local files stay untouched as a backup, and the server saves an automatic pre-migration snapshot first.`}
					testid="row-local-migration"
				>
					<div className="flex flex-wrap items-center gap-2">
						{!migrationPreview ? (
							<Button
								type="button"
								size="xs"
								variant="outline"
								disabled={busy !== null}
								data-testid="migrate-local-preview-btn"
								className="min-h-11 px-3"
								onClick={() => void runLocalMigration(true)}
							>
								<HardDriveUploadIcon className="mr-1.5 size-3.5" aria-hidden />
								{busy === "migrate-preview" ? "Checking…" : "Preview migration"}
							</Button>
						) : (
							<>
								<Button
									type="button"
									size="xs"
									disabled={busy !== null}
									data-testid="migrate-local-apply-btn"
									className="min-h-11 px-3"
									onClick={() => void runLocalMigration(false)}
								>
									{busy === "migrate-apply" ? "Migrating…" : "Confirm & migrate"}
								</Button>
								<Button
									type="button"
									size="xs"
									variant="outline"
									disabled={busy !== null}
									className="min-h-11 px-3"
									onClick={() => setMigrationPreview(null)}
								>
									Cancel
								</Button>
							</>
						)}
					</div>
				</SettingsRow>
			)}

			{migrationPreview?.preview && (
				<div
					role="status"
					data-testid="migration-preview-summary"
					className="my-2 rounded-md border border-border bg-muted/40 px-3 py-2.5 text-xs text-foreground"
				>
					<div className="font-medium">Migration dry-run preview (0 bytes written yet):</div>
					<div className="mt-1 text-muted-foreground">
						{migrationPreview.preview.chatsCreated} new chats · {migrationPreview.preview.chatsUpdated} updated ·{" "}
						{migrationPreview.preview.chatsSkipped} already up-to-date · {migrationPreview.preview.graphNodesAdded} graph nodes ·{" "}
						{migrationPreview.preview.flashcardsRestored} flashcards
					</div>
				</div>
			)}

			{data?.plan && <form key={JSON.stringify(data.plan)} data-testid="row-backup-plan"
				className="space-y-3 rounded-xl border p-4 text-sm" onSubmit={event => {
					event.preventDefault();
					const fields = new FormData(event.currentTarget);
					void updatePlan({ frequency: fields.get("frequency"), keep: Number(fields.get("keep")), includeLibrary: fields.has("library") });
				}}>
				<h3 className="font-medium">Automatic backups</h3>
				<p className="text-xs text-muted-foreground">Saved locally on this server. Missed runs catch up once at startup. Local desktop updates require a backup even when scheduling is off.</p>
				<fieldset disabled={busy !== null} className="space-y-3">
					<div className="flex flex-wrap gap-3">
						<label>Schedule
							<select className="ml-2 min-h-11 rounded-lg border bg-background px-2" name="frequency" defaultValue={data.plan.frequency}>
								<option value="off">Off</option><option value="daily">Daily</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option>
							</select>
						</label>
						<label>Keep automatic archives
							<input className="ml-2 min-h-11 w-20 rounded-lg border bg-background px-2" name="keep" type="number" min={1} max={100} required defaultValue={data.plan.keep}/>
						</label>
					</div>
					<label className="flex min-h-11 items-center gap-2"><input name="library" type="checkbox" defaultChecked={data.plan.includeLibrary}/> Include Study Library in automatic backups</label>
					<p className="text-xs text-muted-foreground">After a successful run, older scheduled and pre-update archives beyond this limit are removed. Manual, migration and restore copies are separate. External originals and credentials are excluded.</p>
					<div className="flex flex-wrap gap-2">
						<Button type="submit" className="min-h-11">Save schedule</Button>
						<Button type="button" className="min-h-11" variant="outline" onClick={()=>void updatePlan({action:"run"})}>Run saved plan now</Button>
					</div>
				</fieldset>
				<p role="status">Last scheduled run · {data.plan.last ? formatTimestamp(data.plan.last) : "None"}<br/>
					Next due · {data.plan.next ? formatTimestamp(data.plan.next) : "Off"}</p>
				{data.plan.error && <p role="alert" className="text-destructive">{data.plan.error}</p>}
				{data.plan.updateError && <p role="alert" className="text-destructive">Update postponed. {data.plan.updateError}</p>}
			</form>}
			{data && (window.lh?.backupFolder || data.folder) && (
				<section className="space-y-2 rounded-xl border p-4 text-sm" data-testid="backup-folder">
					<h3 className="font-medium">Synced folder</h3>
					<p className="text-xs text-muted-foreground">
						Save an extra unencrypted copy of each manual, scheduled and pre-update backup.
						Your sync app handles uploads. Copies stay in this folder until you remove them.
					</p>
					{data.folder?.name && <p className="break-all" role="status">
						{data.folder.name} · {data.folder.last ? `Saved locally ${formatTimestamp(data.folder.last)}` : "No confirmed copy yet"}
					</p>}
					{data.folder?.invalid && <p role="alert">Folder settings unavailable. Choose the folder again on the desktop.</p>}
					{!!data.folder?.failedIds.length && <p role="alert" className="text-destructive">
						{data.backups.some(b => data.folder?.failedIds.includes(b.id))
							? "Folder copy failed. The local backup is safe. Check the folder and free space, then retry."
							: "Folder copy failed. The original archive is no longer available. Create a new backup."}
					</p>}
					<div className="flex flex-wrap gap-2">
						{window.lh?.backupFolder && <>
							<Button disabled={!!busy} className="min-h-11" variant="outline" onClick={() => void configureFolder("choose")}>
								{data.folder ? "Change folder" : "Choose folder"}
							</Button>
							{data.folder && <Button disabled={!!busy} className="min-h-11" variant="ghost" onClick={() => void configureFolder("disable")}>Stop copying</Button>}
						</>}
						{data.backups.filter(b => data.folder?.failedIds.includes(b.id)).map(b =>
							<Button key={b.id} disabled={!!busy} className="min-h-11 h-auto whitespace-normal" onClick={() => void updatePlan({ action: "retry-copy", id: b.id })}>
								Retry copy · {formatReason(b.reason)} · {formatTimestamp(b.createdAt)}
							</Button>)}
					</div>
				</section>
			)}
			<SettingsRow
				label="Backups & Restore"
				hint={
					data
						? `Current data: ${formatCounts(data.current)}. Backups exclude API keys and login credentials; every restore saves an automatic safety snapshot first.`
						: loading
							? "Loading backup inventory…"
							: "Back up or restore chats, knowledge graph, attachments, and flashcards."
				}
				testid="row-backups"
			>
				<div className="flex flex-wrap items-center gap-2">
					<label className="flex min-h-11 w-full flex-wrap items-center gap-2 text-xs">
						<input type="checkbox" checked={includeLibrary} disabled={busy !== null} onChange={(event) => setIncludeLibrary(event.target.checked)} className="accent-primary" />
						Include Study Library{data && (data.current.libraryBytes === undefined ? " (size unavailable)" : ` (${formatBytes(data.current.libraryBytes)})`)}
						{data && (!includeLibrary || data.current.libraryBytes !== undefined) && <span className="text-muted-foreground">Estimated uncompressed size {formatBytes((data.current.coreBytes ?? 0) + (includeLibrary ? data.current.libraryBytes ?? 0 : 0))}</span>}
					</label>
					<Button
						type="button"
						size="xs"
						variant="outline"
						disabled={busy !== null}
						data-testid="backup-create-download"
						className="min-h-11 px-3"
						onClick={() => void handleCreateBackup(true)}
					>
						<DownloadIcon className="mr-1.5 size-3.5" aria-hidden />
						{busy === "create" ? "Backing up…" : "Backup & download"}
					</Button>
					<Button
						type="button"
						size="xs"
						variant="outline"
						disabled={busy !== null}
						data-testid="backup-restore-file-btn"
						className="min-h-11 px-3"
						onClick={() => fileInputRef.current?.click()}
					>
						<UploadIcon className="mr-1.5 size-3.5" aria-hidden />
						Restore from file…
					</Button>
					<input
						ref={fileInputRef}
						type="file"
						accept=".tar.gz,.tgz,application/gzip"
						className="hidden"
						onChange={(e) => {
							const f = e.target.files?.[0] ?? null;
							e.target.value = "";
							void handleFilePicked(f);
						}}
					/>
				</div>
			</SettingsRow>

			{error && (
				<div role="alert" data-testid="backup-error" className="my-2 rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-xs text-destructive">
					{error}
				</div>
			)}
			{notice && (
				<div role="status" data-testid="backup-notice" className="my-2 rounded-md border border-border bg-muted/50 px-3 py-2 text-xs text-foreground">
					{notice}
				</div>
			)}

			{selectedFile && (
				<div data-testid="backup-file-preview" className="my-2 rounded-md border border-border bg-muted/30 p-3 text-xs">
					<div className="font-medium text-foreground">{selectedFile.name}</div>
					<RestorePicker choice={restoreMode} disabled={!!busy} preview={filePreview}
						onChange={choice => void runFileImport(selectedFile, choice, true)} />
					<div className="mt-2.5 flex items-center gap-2">
						<Button
							type="button"
							size="xs"
							disabled={busy !== null || !filePreview}
							data-testid="backup-file-apply"
							className="min-h-11 px-3"
							onClick={() => void runFileImport(selectedFile, restoreMode, false)}
						>
							{busy === "apply-file" ? "Restoring…" : restoreMode === "replace" ? "Replace & restore" : "Merge backup"}
						</Button>
						<Button
							type="button"
							size="xs"
							variant="outline"
							disabled={busy !== null}
							className="min-h-11 px-3"
							onClick={() => {
								setSelectedFile(null);
								setFilePreview(null);
								void clearStagedArchive();
							}}
						>
							Cancel
						</Button>
					</div>
				</div>
			)}

			{data && data.backups.length > 0 && (
				<div data-testid="backup-snapshots-list" className="mt-2 space-y-1.5">
					<div className="flex items-center gap-1.5 text-[11px] uppercase tracking-wider text-muted-foreground">
						<ShieldCheckIcon className="size-3.5" aria-hidden />
						<span>Saved snapshots ({data.backups.length})</span>
					</div>
					{data.backups.map((snap) => (
						<div
							key={snap.id}
							data-testid="backup-snapshot-row"
							className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/70 bg-background/60 px-3 py-2 text-xs"
						>
							<div className="min-w-0 flex-1">
								<div className="font-medium text-foreground">
									{formatReason(snap.reason)} · {formatTimestamp(snap.createdAt)}
								</div>
								<div className="text-muted-foreground">
									{formatCounts(snap.counts)} · {formatBytes(snap.sizeBytes)}{snap.includesLibrary === false ? " · Library excluded" : ""}
								</div>
							</div>
							{confirmRestoreId === snap.id && <RestorePicker choice={snapshotChoice} preview={snapshotPreview}
								disabled={!!busy} onChange={choice => void handleRestoreSnapshot(snap.id, choice, true)} />}
							<div className="flex flex-wrap items-center gap-1.5">
								<a
									href={`/api/backups/${encodeURIComponent(snap.id)}`}
									download={`learnharness-${snap.id}.tar.gz`}
									className="inline-flex min-h-9 items-center rounded-md border border-border px-2.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
								>
									<DownloadIcon className="mr-1 size-3" aria-hidden />
									Download
								</a>
								{confirmRestoreId === snap.id ? (
									<>
										<Button
											type="button"
											size="xs"
											disabled={busy !== null || !snapshotPreview}
											data-testid={`backup-confirm-restore-${snap.id}`}
											className="min-h-9 px-2.5"
											onClick={() => void handleRestoreSnapshot(snap.id, snapshotChoice, false)}
										>
											{busy === `restore:${snap.id}` ? (snapshotPreview ? "Restoring…" : "Checking…") : snapshotChoice === "replace" ? "Confirm restore" : "Confirm merge"}
										</Button>
										<Button
											type="button"
											size="xs"
											variant="outline"
											disabled={busy !== null}
											className="min-h-9 px-2"
											onClick={() => setConfirmRestoreId(null)}
										>
											Cancel
										</Button>
									</>
								) : (
									<Button
										type="button"
										size="xs"
										variant="outline"
										disabled={busy !== null}
										data-testid={`backup-restore-${snap.id}`}
										className="min-h-9 px-2.5"
										onClick={() => {
											setDeleting(null);
											void handleRestoreSnapshot(snap.id, "replace", true);
										}}
									>
										<RotateCcwIcon className="mr-1 size-3" aria-hidden />
										Restore
									</Button>
								)}
								<Button
									ref={(el) => {
										deleteTriggerRefs.current[snap.id] = el;
									}}
									type="button"
									size="xs"
									variant="outline"
									aria-label={`Delete backup ${snap.id}`}
									aria-expanded={deleting === snap.id}
									aria-controls={deleting === snap.id ? `backup-delete-confirm-${snap.id}` : undefined}
									disabled={busy !== null}
									className="min-h-9 px-2 text-muted-foreground hover:text-destructive"
									onClick={() => {
										setConfirmRestoreId(null);
										setDeleting(snap.id);
									}}
								>
									<Trash2Icon className="size-3.5" aria-hidden />
								</Button>
								{deleting === snap.id && (
									<div
										id={`backup-delete-confirm-${snap.id}`}
										role="group"
										aria-labelledby={`backup-delete-warning-${snap.id}`}
										className="w-full max-w-64 space-y-2 rounded-lg border border-destructive/30 bg-destructive/5 p-2.5 text-xs"
									>
										<p id={`backup-delete-warning-${snap.id}`} role="alert">
											Permanently delete this server backup? Current data and downloaded copies stay unchanged.
										</p>
										<div className="flex flex-wrap gap-2">
											<Button
												ref={cancelDeleteRef}
												type="button"
												variant="outline"
												className="min-h-11"
												disabled={!!busy}
												onClick={() => {
													const id = snap.id;
													setDeleting(null);
													requestAnimationFrame(() => deleteTriggerRefs.current[id]?.focus());
												}}
											>
												Cancel
											</Button>
											<Button
												type="button"
												variant="destructive"
												className="min-h-11"
												aria-describedby={`backup-delete-warning-${snap.id}`}
												disabled={!!busy}
												onClick={() => void handleDeleteSnapshot(snap.id)}
											>
												Delete permanently
											</Button>
										</div>
									</div>
								)}
							</div>
						</div>
					))}
				</div>
			)}
		</>
	);
}
