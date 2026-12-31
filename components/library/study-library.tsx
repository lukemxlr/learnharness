"use client";

import { FlashcardLink } from "@/components/flashcard-link";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeftIcon, EllipsisIcon, FileTextIcon, FolderIcon, UploadIcon } from "lucide-react";
import { TopBar } from "@/components/top-bar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useServerEvent } from "@/components/server-events";
import { ATTACHMENT_INPUT_ACCEPT } from "@/src/core";
import type { LibraryEntry, LibraryListResponse, LibraryUploadResult, LibraryUsageByEntry, LibraryUsageSummary } from "@/src/core";
import { LibraryDialog, libraryRequest, type LibraryRequestError } from "./library-picker";
import { LibraryReaderPanel } from "./library-reader";

function countLabel(count: number, noun: string) {
	return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function uploadSummary(report: LibraryUploadResult) {
	return [
		report.added.length && `Added ${countLabel(report.added.length, "file")}`,
		report.updated.length && `Updated ${countLabel(report.updated.length, "file")}`,
		report.foldersCreated && `Created ${countLabel(report.foldersCreated, "folder")}`,
	].filter(Boolean).join(" · ") || "No changes made";
}

function storageSize(bytes: number): string {
	if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
	if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
	return bytes >= 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${bytes} B`;
}

/** The entry plus, for folders, every descendant by parent chain (stable across renames/moves). */
export function libraryEntryAndDescendants(entries: readonly LibraryEntry[], entry: LibraryEntry): LibraryEntry[] {
	if (entry.kind !== "folder") return entries.filter((e) => e.id === entry.id);
	const out: LibraryEntry[] = [];
	const queue: LibraryEntry[] = [entry];
	const seen = new Set<string>();
	while (queue.length > 0) {
		const current = queue.shift()!;
		if (seen.has(current.id)) continue;
		seen.add(current.id);
		out.push(current);
		for (const child of entries) if (child.parentId === current.id) queue.push(child);
	}
	return out;
}

/** Per-entry ID sets for an entry and its descendants — the guarded-deletion expectation. */
export function usageByEntryFor(
	entries: readonly LibraryEntry[],
	usageById: Record<string, LibraryUsageSummary> | undefined,
	entry: LibraryEntry,
): LibraryUsageByEntry {
	const out: LibraryUsageByEntry = {};
	for (const e of libraryEntryAndDescendants(entries, entry)) {
		const usage = usageById?.[e.id];
		out[e.id] = {
			chatIds: [...(usage?.chatIds ?? [])],
			goalIds: [...(usage?.goalIds ?? [])],
			examSimIds: [...(usage?.examSimIds ?? [])],
			...(usage?.flashcardIds ? { flashcardIds: [...usage.flashcardIds] } : {}),
		};
	}
	return out;
}

/** Usage of an entry plus, for folders, every descendant — each owning place once. */
export function aggregateUsageFor(
	entries: readonly LibraryEntry[],
	usageById: Record<string, LibraryUsageSummary> | undefined,
	entry: LibraryEntry,
): LibraryUsageSummary {
	const ids = libraryEntryAndDescendants(entries, entry).map((e) => e.id);
	const out: LibraryUsageSummary = { chatIds: [], goalIds: [], examSimIds: [], totalRefs: 0 };
	for (const id of ids) {
		const usage = usageById?.[id];
		if (!usage) continue;
		for (const cardId of usage.flashcardIds ?? []) if (!(out.flashcardIds ??= []).includes(cardId)) { out.flashcardIds.push(cardId); out.totalRefs++; }
		for (const [k, v] of Object.entries(usage.flashcardTitles ?? {})) (out.flashcardTitles ??= {})[k] ??= v;
		for (const chatId of usage.chatIds) if (!out.chatIds.includes(chatId)) { out.chatIds.push(chatId); out.totalRefs++; }
		for (const goalId of usage.goalIds) if (!out.goalIds.includes(goalId)) { out.goalIds.push(goalId); out.totalRefs++; }
		for (const examSimId of usage.examSimIds) if (!out.examSimIds.includes(examSimId)) { out.examSimIds.push(examSimId); out.totalRefs++; }
		for (const [k, v] of Object.entries(usage.chatTitles ?? {})) (out.chatTitles ??= {})[k] ??= v;
		for (const [k, v] of Object.entries(usage.goalTitles ?? {})) (out.goalTitles ??= {})[k] ??= v;
		for (const [k, v] of Object.entries(usage.examSimTitles ?? {})) (out.examSimTitles ??= {})[k] ??= v;
	}
	return out;
}

function matchesUsage(usage: LibraryUsageSummary, byEntry: LibraryUsageByEntry): boolean {
	const entries = Object.values(byEntry);
	const cards = new Set(entries.flatMap(e => e?.flashcardIds ?? []));
	if (cards.size !== (usage.flashcardIds?.length ?? 0) || usage.flashcardIds?.some(id => !cards.delete(id))) return false;
	return (["chatIds", "goalIds", "examSimIds"] as const).every((field) => {
		if (!Array.isArray(usage[field]) || !entries.every((entry) => Array.isArray(entry?.[field]))) return false;
		const ids = new Set(entries.flatMap((entry) => entry[field]));
		return usage[field].length === ids.size && usage[field].every((id) => ids.delete(id));
	});
}

/** One display row per affected place: kind + title (fallback when a record has no title). */
export function libraryUsageRows(usage: LibraryUsageSummary): Array<{ key: string; label: string }> {
	return [
		...(usage.flashcardIds ?? []).map(id => ({ key: `card:${id}`, label: `Flashcard: ${usage.flashcardTitles?.[id]?.trim() || "Untitled card"}` })),
		...usage.chatIds.map((id) => ({ key: `chat:${id}`, label: `Chat: ${usage.chatTitles?.[id]?.trim() || "Untitled chat"}` })),
		...usage.goalIds.map((id) => ({ key: `goal:${id}`, label: `Study plan: ${usage.goalTitles?.[id]?.trim() || "Untitled study plan"}` })),
		...usage.examSimIds.map((id) => ({ key: `exam:${id}`, label: `Practice exam: ${usage.examSimTitles?.[id]?.trim() || "Untitled practice exam"}` })),
	];
}

type Upload = { file: File; path: string };
type Action = { type: "new" } | { type: "actions" | "rename" | "move" | "delete"; entry: LibraryEntry };

async function collectDroppedFiles(entries: FileSystemEntry[]): Promise<Upload[]> {
	const files: Upload[] = [];
	async function visit(entry: FileSystemEntry, depth: number) {
		if (depth > 10 || files.length >= 500) throw new Error("Upload a maximum of 500 files across 10 folder levels.");
		if (entry.isFile) {
			const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
			files.push({ file, path: entry.fullPath.slice(1) });
		} else if (entry.isDirectory) {
			const reader = (entry as FileSystemDirectoryEntry).createReader();
			for (;;) {
				const children = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
				if (!children.length) break;
				for (const child of children) await visit(child, depth + 1);
			}
		}
	}
	for (const entry of entries) await visit(entry, 1);
	return files;
}

export function StudyLibrary({ initial }: { initial: LibraryListResponse }) {
	const [data, setData] = useState(initial);
	const [folderId, setFolderId] = useState<string | null>(null);
	const [search, setSearch] = useState("");
	const [error, setError] = useState("");
	const [report, setReport] = useState<LibraryUploadResult>();
	const [busy, setBusy] = useState(false);
	const [action, setAction] = useState<Action>();
	const [readerEntry, setReaderEntry] = useState<LibraryEntry | null>(null);
	// Per-entry usage shown when the delete dialog opened; the server refuses (409)
	// when it changed since. Display rows mirror that snapshot (updated only from a
	// 409 answer or a successful refresh — never silently from stale dialog state).
	const deleteExpected = useRef<LibraryUsageByEntry | null>(null);
	const [deleteRows, setDeleteRows] = useState<Array<{ key: string; label: string }>>([]);
	const [deleteBlocked, setDeleteBlocked] = useState(false);
	const [name, setName] = useState("");
	const [target, setTarget] = useState("");
	const filesInput = useRef<HTMLInputElement>(null);
	const folderInput = useRef<HTMLInputElement>(null);
	const zipInput = useRef<HTMLInputElement>(null);
	const [platform, setPlatform] = useState<"touch" | "desktop">();
	useEffect(() => {
		const touch = /iPad|iPhone/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
		setPlatform(touch ? "touch" : "desktop");
	}, []);
	const folder = data.entries.find((entry) => entry.id === folderId);
	const activeFolderId = folder?.id ?? null;
	const byId = new Map(data.entries.map((entry) => [entry.id, entry]));
	const ancestors: LibraryEntry[] = [];
	for (let entry = folder; entry && ancestors.length <= 10; entry = byId.get(entry.parentId ?? "")) ancestors.unshift(entry);
	const visible = data.entries.filter((entry) => {
		if (!search.trim()) return entry.parentId === activeFolderId;
		return (!folder || entry.relPath.startsWith(`${folder.relPath}/`)) && entry.relPath.toLowerCase().includes(search.trim().toLowerCase());
	});
	function applyDeleteView(entries: readonly LibraryEntry[], usageById: Record<string, LibraryUsageSummary> | undefined, entry: LibraryEntry) {
		deleteExpected.current = usageByEntryFor(entries, usageById, entry);
		setDeleteRows(libraryUsageRows(aggregateUsageFor(entries, usageById, entry)));
		setDeleteBlocked(false);
	}

	async function refresh() {
		const fresh = await libraryRequest<LibraryListResponse>("/api/library?usage=1", { cache: "no-store" });
		setData(fresh);
		return fresh;
	}
	useServerEvent("library-changed", () => void refresh().catch(() => undefined));

	async function upload(entries: Upload[]) {
		if (busy || entries.length === 0) return;
		setBusy(true);
		setError("");
		setReport(undefined);
		try {
			const form = new FormData();
			if (activeFolderId) form.append("parentId", activeFolderId);
			for (const { file, path } of entries) {
				form.append("file", file);
				form.append("path", path);
			}
			setReport(await libraryRequest<LibraryUploadResult>("/api/library/upload", { method: "POST", body: form }));
			await refresh();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not upload files.");
		} finally {
			setBusy(false);
		}
	}
	function onInput(event: React.ChangeEvent<HTMLInputElement>) {
		void upload(Array.from(event.target.files ?? [], (file) => ({ file, path: file.webkitRelativePath || file.name })));
		event.target.value = "";
	}
	function showAction(next: Action) {
		setError("");
		setName(next.type === "rename" ? next.entry.name : "");
		setTarget(next.type === "move" ? next.entry.parentId ?? "" : "");
		if (next.type === "delete") applyDeleteView(data.entries, data.usageById, next.entry);
		setAction(next);
	}
	async function mutate(event: React.FormEvent) {
		event.preventDefault();
		if (!action || action.type === "actions") return;
		const deleteEntry = action.type === "delete" ? action.entry : null;
		if (deleteEntry && (deleteBlocked || deleteExpected.current === null)) {
			setError("The current usage could not be loaded, so deletion is blocked. Close and reopen this dialog to try again.");
			return;
		}
		setBusy(true);
		setError("");
		try {
			const url = action.type === "new" ? "/api/library" : `/api/library/${action.entry.id}`;
			const body = action.type === "new" ? { name, parentId: activeFolderId }
				: action.type === "rename" ? { name }
					: action.type === "move" ? { parentId: target || null }
						: { expectedUsage: deleteExpected.current };
			await libraryRequest(url, {
				method: action.type === "new" ? "POST" : action.type === "delete" ? "DELETE" : "PATCH",
				headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
			});
			setAction(undefined);
			await refresh();
		} catch (err) {
			if (deleteEntry && (err as LibraryRequestError).status === 409) {
				const payload = (err as LibraryRequestError).data as { usage?: LibraryUsageSummary; usageByEntry?: LibraryUsageByEntry } | undefined;
				if (payload?.usage && payload.usageByEntry?.[deleteEntry.id] && matchesUsage(payload.usage, payload.usageByEntry)) {
					deleteExpected.current = payload.usageByEntry;
					setDeleteRows(libraryUsageRows(payload.usage));
					setDeleteBlocked(false);
					setError("Usage changed since this dialog opened. Review the updated list and confirm again.");
				} else {
					deleteExpected.current = null;
					setDeleteRows([]);
					setDeleteBlocked(true);
					setError("Usage changed, but the current uses could not be loaded. Close and reopen this dialog.");
				}
			} else {
				setError(err instanceof Error ? err.message : "Could not update Study Library.");
			}
		} finally {
			setBusy(false);
		}
	}

	return (
		<div className="study-page font-sans flex h-full min-h-0 flex-col">
			<TopBar>
				<h1 className="min-w-0 flex-1 truncate font-title text-2xl sm:text-3xl">Study Library</h1>
				<span className="shrink-0 text-xs tabular-nums text-muted-foreground">{storageSize(data.totalBytes)} / {storageSize(data.quotaBytes)}</span>
			</TopBar>
			<div className="min-h-0 overflow-y-auto">
				<main className="mx-auto max-w-5xl space-y-4 px-4 py-5 sm:px-7"
					onDragOver={(event) => { if (event.dataTransfer.types.includes("Files")) event.preventDefault(); }}
					onDrop={(event) => {
						if (!event.dataTransfer.types.includes("Files")) return;
						event.preventDefault();
						event.stopPropagation();
						const flat = Array.from(event.dataTransfer.files, (file) => ({ file, path: file.name }));
						const entries = Array.from(event.dataTransfer.items, (item) => item.webkitGetAsEntry?.()).filter((entry): entry is FileSystemEntry => Boolean(entry));
						void (entries.length ? collectDroppedFiles(entries) : Promise.resolve(flat))
							.then(upload).catch((err: Error) => setError(err.message));
					}}>
					<div className="flex flex-wrap items-center justify-between gap-3">
						<nav aria-label="Library folders" className="flex min-w-0 flex-wrap items-center gap-1 text-sm">
							{folder && (
								<Button type="button" variant="ghost" size="icon" className="size-11 shrink-0"
									aria-label="Back to parent folder" onClick={() => { setFolderId(folder.parentId); setSearch(""); }}>
									<ArrowLeftIcon className="size-4" />
								</Button>
							)}
							<button type="button" className="min-h-11 rounded px-2 hover:bg-accent" onClick={() => { setFolderId(null); setSearch(""); }}>Library</button>
							{ancestors.map((entry) => (
								<div key={entry.id} className="flex min-w-0 items-center gap-1">
									<span aria-hidden="true" className="text-muted-foreground">/</span>
									<button type="button" className="min-h-11 rounded px-2 text-left break-all hover:bg-accent" aria-current={entry.id === activeFolderId ? "location" : undefined} onClick={() => { setFolderId(entry.id); setSearch(""); }}>{entry.name}</button>
								</div>
							))}
						</nav>
						<Button type="button" variant="outline" className="min-h-11" disabled={busy || !platform} onClick={() => showAction({ type: "new" })}>New folder</Button>
					</div>
					<div className={visible.length || search ? "border-y py-4" : "study-focus rounded-xl p-6 sm:p-10"}>
						{!visible.length && !search && (
							<div className="mb-6">
								<h2 className="font-title text-2xl">{activeFolderId ? "This folder is empty" : "Bring your materials into a lesson"}</h2>
								<p className="mt-2 text-lg text-muted-foreground">{activeFolderId ? "Upload files here or move them from another folder." : "Upload your notes here, then choose which files to share with your tutor in each session."}</p>
							</div>
						)}
						<div className="flex flex-wrap gap-2">
							<Button type="button" className="study-primary min-h-11 gap-2" disabled={busy || !platform} onClick={() => filesInput.current?.click()}><UploadIcon className="size-4" />Upload files</Button>
							{platform === "desktop" && <Button type="button" variant="outline" className="min-h-11" disabled={busy} onClick={() => folderInput.current?.click()}>Upload folder</Button>}
							<Button type="button" variant="outline" className="min-h-11" disabled={busy || !platform} onClick={() => zipInput.current?.click()}>Upload ZIP</Button>
						</div>
						<input hidden ref={filesInput} type="file" aria-label="Files to upload" multiple accept={ATTACHMENT_INPUT_ACCEPT} onChange={onInput} />
						<input hidden ref={folderInput} type="file" aria-label="Folder to upload" multiple {...{ webkitdirectory: "" }} onChange={onInput} />
						<input hidden ref={zipInput} type="file" aria-label="ZIP to upload" accept=".zip" onChange={onInput} />
						<p className="mt-2 text-sm text-muted-foreground">{busy ? "Working…" : platform === "touch" ? "To upload a folder, touch and hold it in Files, choose Compress, then upload the ZIP." : "Drop files, folders, or ZIPs here."}</p>
					</div>
					{error && !action && <p role="alert" className="text-sm text-destructive">{error}</p>}
					{report && <div role="status" className="rounded-lg border px-4 py-3 text-sm">
						<p>{uploadSummary(report)}</p>
						{report.skipped.length > 0 && <details className="mt-2"><summary className="cursor-pointer">{report.skipped.length} skipped</summary>
							<ul className="mt-1 space-y-1 text-muted-foreground">{report.skipped.map((item, index) => <li key={index}>{item.path} · {item.reason}</li>)}</ul>
						</details>}
					</div>}
					{(visible.length > 0 || search) && <Input className="min-h-11" type="search" value={search} onChange={(event) => setSearch(event.target.value)} aria-label="Filter Library" placeholder="Filter files and folders…" />}
					{visible.length === 0 ? (search && <p className="py-8 text-center text-muted-foreground">No matching items.</p>) :
						<ul className="divide-y rounded-xl border bg-card/50">
							{visible.map((entry) => {
								const Icon = entry.kind === "folder" ? FolderIcon : FileTextIcon;
								const label = search ? entry.relPath : entry.name;
								const usage = aggregateUsageFor(data.entries, data.usageById, entry).totalRefs;
								const row = <><Icon className="size-4 shrink-0 text-muted-foreground" /><span className="min-w-0 break-all text-sm font-medium">{label}</span></>;
								return (
									<li key={entry.id} className="flex min-h-12 items-center gap-2 px-2 sm:px-3">
										{entry.kind === "folder"
											? <button type="button" className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-left hover:bg-accent" onClick={() => { setFolderId(entry.id); setSearch(""); }}>{row}</button>
											: <a className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-md px-2 hover:bg-accent" href={`/api/library/${entry.id}/content?preview=1`} target="_blank" rel="noreferrer"
												onClick={(event) => {
													if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
													event.preventDefault();
													setReaderEntry(entry);
												}}>{row}</a>}
										<span className="shrink-0 text-xs text-muted-foreground">{entry.kind === "file" ? storageSize(entry.sizeBytes ?? 0) : countLabel(data.entries.filter((child) => child.parentId === entry.id).length, "item")}</span>
										{usage > 0 && <span className="hidden text-xs text-muted-foreground sm:inline">Used in {usage}</span>}
										<Button type="button" variant="ghost" className="min-h-11 min-w-11 px-2" disabled={busy || !platform} aria-label={`Actions for ${entry.name}`} onClick={() => showAction({ type: "actions", entry })}><EllipsisIcon className="size-4" /></Button>
									</li>
								);
							})}
						</ul>}
				</main>
			</div>
			{action && <LibraryDialog title={action.type === "new" ? "New folder" : action.type === "actions" ? action.entry.name : `${action.type[0]!.toUpperCase()}${action.type.slice(1)} ${action.entry.name}`} onClose={() => { if (!busy) setAction(undefined); }}>
				{action.type === "actions" ? <div className="flex flex-col gap-2">
					<Link className="rounded-md px-3 py-3 text-sm hover:bg-accent" href={`/chat/new?library=${action.entry.id}`}>Start new lesson with this</Link>
					{action.entry.kind === "file" && <button type="button" className="rounded-md px-3 py-3 text-left text-sm hover:bg-accent" onClick={() => { const entry = action.entry; setAction(undefined); setReaderEntry(entry); }}>Read</button>}
					<Link className="rounded-md px-3 py-3 text-sm hover:bg-accent" href={`/exams?library=${action.entry.id}`}>Practice exam from this</Link>
					{action.entry.kind === "file" && <FlashcardLink from="library" id={action.entry.id} />}
					{action.entry.kind === "file" && <a className="rounded-md px-3 py-3 text-sm hover:bg-accent" href={`/api/library/${action.entry.id}/content?download=1`}>Download</a>}
					{(["rename", "move", "delete"] as const).map((type) => <Button key={type} type="button" variant="outline" className="min-h-11 justify-start" onClick={() => showAction({ type, entry: action.entry })}>{type === "move" ? "Move to folder…" : type === "rename" ? "Rename" : "Delete"}</Button>)}
				</div> : <form onSubmit={mutate} className="space-y-4">
					{(action.type === "new" || action.type === "rename") && <label className="block space-y-1 text-sm">Name<Input className="min-h-11" required value={name} onChange={(event) => setName(event.target.value)} /></label>}
					{action.type === "move" && <label className="block space-y-1 text-sm">Destination folder
						<select className="block min-h-11 w-full rounded-md border bg-background px-3" value={target} onChange={(event) => setTarget(event.target.value)}>
							<option value="">Library</option>
							{data.entries.filter((entry) => entry.kind === "folder" && entry.id !== action.entry.id && !entry.relPath.startsWith(`${action.entry.relPath}/`)).map((entry) => <option key={entry.id} value={entry.id}>{entry.relPath}</option>)}
						</select>
					</label>}
					{action.type === "delete" && <div className="space-y-2 text-sm text-muted-foreground">
						<p>{action.entry.kind === "folder" ? "The folder and all its files will be deleted." : "This file will be deleted."}</p>
						{deleteRows.length > 0 && <>
							<p>Linked in these places — deleting removes the material there; past learning records stay and show the source as missing:</p>
							<ul className="list-disc space-y-1 pl-5">
								{deleteRows.map((row) => <li key={row.key}>{row.label}</li>)}
							</ul>
						</>}
					</div>}
					{error && <p role="alert" className="text-sm text-destructive">{error}</p>}
					<div className="flex justify-end gap-2">
						<Button type="button" variant="outline" disabled={busy} onClick={() => setAction(undefined)}>Cancel</Button>
						<Button type="submit" variant={action.type === "delete" ? "destructive" : "default"} disabled={busy || (action.type === "delete" && deleteBlocked)}>{busy ? "Working…" : action.type === "delete" ? "Delete" : "Save"}</Button>
					</div>
				</form>}
			</LibraryDialog>}
			{readerEntry && <LibraryReaderPanel key={readerEntry.id} entry={readerEntry} entries={data.entries} onClose={() => setReaderEntry(null)} />}
		</div>
	);
}
