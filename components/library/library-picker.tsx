"use client";

import { useEffect, useState } from "react";
import { ArrowLeftIcon, FolderOpenIcon } from "lucide-react";
import { HostDialog } from "@/components/host-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { LibraryEntry, LibraryListResponse, LibraryRef } from "@/src/core";

export type LibraryRequestError = Error & { status?: number; data?: unknown };

export async function libraryRequest<T>(url: string, options?: RequestInit): Promise<T> {
	const response = await fetch(url, options);
	if (!response.ok) {
		const data = await response.json().catch(() => null);
		const error = new Error(data?.error ?? "Study Library request failed.") as LibraryRequestError;
		error.status = response.status;
		error.data = data;
		throw error;
	}
	return response.json();
}

export function useKnownLibraryIds(refs?: readonly LibraryRef[]) {
	const key = refs?.map((ref) => ref.id).join(",") ?? "";
	const [known, setKnown] = useState<{ key: string; ids: Set<string> } | null>(null);
	if (known && known.key !== key) setKnown(null);
	useEffect(() => {
		if (!key) return;
		const controller = new AbortController();
		void libraryRequest<LibraryListResponse>("/api/library", { cache: "no-store", signal: controller.signal })
			.then(({ entries }) => {
				if (!controller.signal.aborted) setKnown({ key, ids: new Set(entries.map((entry) => entry.id)) });
			})
			.catch(() => undefined);
		return () => controller.abort();
	}, [key]);
	return known?.ids ?? null;
}

export function toLibraryRef(entry: LibraryEntry): LibraryRef {
	return { id: entry.id, kind: entry.kind, labelSnapshot: entry.relPath };
}

export function studyPlanFolderPath(goalTitle?: string): string {
	const clean = (goalTitle ?? "")
		.normalize("NFC")
		.replace(/[\x00-\x1f\x7f<>:"/\\|?*]/g, " ")
		.replace(/\s+/g, " ")
		.trim()
		.replace(/[. ]+$/, "")
		.slice(0, 120)
		.trim();
	return clean && clean !== "." && clean !== ".." ? `Study Plans/${clean}` : "Study Plans/Untitled Plan";
}

export function LibraryDialog({ title, children, onClose }: { title: string; children: React.ReactNode; onClose: () => void }) {
	return (
		<HostDialog open aria-label={title} onClose={onClose}
			backdropProps={{ className: "fixed inset-0 flex items-center justify-center bg-background/80 p-4" }}
			frame={<div className="study-page font-sans max-h-[85dvh] w-full max-w-lg overflow-y-auto rounded-xl border bg-card p-5 shadow-xl [&_button]:min-h-11 [&_button]:min-w-11" />}>
			<h2 className="mb-4 text-xl font-semibold">{title}</h2>
			{children}
		</HostDialog>
	);
}

export function LibraryPicker({ value, onChange, label = "From Library", showSelection = true, disabled = false }: {
	value: readonly LibraryRef[];
	onChange: (refs: LibraryRef[]) => void | Promise<void>;
	label?: string;
	showSelection?: boolean;
	disabled?: boolean;
}) {
	const [open, setOpen] = useState(false);
	const [ready, setReady] = useState(false);
	useEffect(() => setReady(true), []);
	return (
		<>
			<Button type="button" variant="outline" size="sm" disabled={!ready || disabled} className="min-h-11 gap-2" onClick={() => setOpen(true)}>
				<FolderOpenIcon className="size-4" /> {label}{showSelection && value.length > 0 ? ` (${value.length})` : ""}
			</Button>
			{open && <Selection value={value} onChange={onChange} onClose={() => setOpen(false)} />}
		</>
	);
}

function Selection({ value, onChange, onClose }: {
	value: readonly LibraryRef[];
	onChange: (refs: LibraryRef[]) => void | Promise<void>;
	onClose: () => void;
}) {
	const [items, setItems] = useState<LibraryEntry[] | null>(null);
	const [folderId, setFolderId] = useState<string | null>(null);
	const [selected, setSelected] = useState(() => new Map(value.map((ref) => [ref.id, ref])));
	const [search, setSearch] = useState("");
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState("");
	useEffect(() => {
		const controller = new AbortController();
		void libraryRequest<LibraryListResponse>("/api/library", { signal: controller.signal, cache: "no-store" })
			.then((data) => setItems(data.entries))
			.catch((err: Error) => { if (!controller.signal.aborted) setError(err.message); });
		return () => controller.abort();
	}, []);
	const byId = new Map(items?.map((item) => [item.id, item]));
	const folder = folderId ? byId.get(folderId) : undefined;
	const missing = items ? [...selected.values()].filter((ref) => !byId.has(ref.id)) : [];
	const query = search.trim().toLowerCase();
	const filtered = items?.filter((item) => item.parentId === folderId && item.name.toLowerCase().includes(query));
	function openFolder(id: string | null) {
		setFolderId(id);
		setSearch("");
	}
	function toggle(ref: LibraryRef) {
		setSelected((previous) => {
			const next = new Map(previous);
			if (next.has(ref.id)) next.delete(ref.id);
			else next.set(ref.id, ref);
			return next;
		});
	}
	return (
		<LibraryDialog title="Choose study materials" onClose={() => { if (!saving) onClose(); }}>
			{folder && (
				<div className="mb-2 flex items-center gap-2 text-sm">
					<Button type="button" variant="ghost" size="icon" className="size-11 shrink-0"
						aria-label="Back to parent folder" onClick={() => openFolder(folder.parentId)}>
						<ArrowLeftIcon className="size-4" />
					</Button>
					<span className="break-all">{folder.relPath}</span>
				</div>
			)}
			<Input className="min-h-11" type="search" aria-label="Filter study materials" placeholder="Filter study materials…" value={search} onChange={(e) => setSearch(e.target.value)} />
			<div className="my-3 max-h-[44dvh] overflow-y-auto">
				{!items && !error && <p role="status" className="py-3 text-sm text-muted-foreground">Loading materials…</p>}
				{filtered?.length === 0 && <p className="py-3 text-sm text-muted-foreground">{query ? "No matching materials." : folder ? "This folder is empty." : "Your Study Library is empty."}</p>}
				{filtered?.map((item) => item.kind === "folder" ? (
					<div key={item.id} className="flex items-center gap-1 text-sm">
						<label className="grid size-11 shrink-0 cursor-pointer place-items-center rounded-md hover:bg-accent">
							<input type="checkbox" aria-label={`Select folder ${item.name}`} checked={selected.has(item.id)}
								onChange={() => toggle(toLibraryRef(item))} className="size-4 accent-primary" />
						</label>
						<button type="button" className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-left hover:bg-accent"
							onClick={() => openFolder(item.id)}>
							<FolderOpenIcon className="size-4 shrink-0" />
							<span className="break-all">{item.name}</span>
						</button>
					</div>
				) : (
					<label key={item.id} className="flex min-h-11 cursor-pointer items-center gap-3 rounded-md px-3.5 py-1.5 text-sm hover:bg-accent">
						<input type="checkbox" checked={selected.has(item.id)} onChange={() => toggle(toLibraryRef(item))} className="size-4 shrink-0 accent-primary" />
						<span className="break-all">{item.name}</span>
					</label>
				))}
				{missing.map((ref) => (
					<label key={ref.id} className="flex min-h-11 items-center gap-3 px-2 text-sm text-muted-foreground">
						<input type="checkbox" checked onChange={() => toggle(ref)} className="size-4 shrink-0 accent-primary" />
						<span>{ref.labelSnapshot ?? ref.id} (removed from Library)</span>
					</label>
				))}
			</div>
			{error && <p role="alert" className="mb-3 text-sm text-destructive">{error}</p>}
			<div className="flex flex-wrap justify-end gap-2">
				<Button type="button" variant="outline" disabled={saving} onClick={onClose}>Cancel</Button>
				<Button type="button" disabled={saving || !items} onClick={async () => {
					setSaving(true);
					setError("");
					try {
						await onChange([...selected.values()].map((ref) => {
							const item = byId.get(ref.id);
							return item ? toLibraryRef(item) : ref;
						}));
						onClose();
					} catch (err) {
						setError(err instanceof Error ? err.message : "Could not save materials.");
					} finally {
						setSaving(false);
					}
				}}>{saving ? "Saving…" : `Use selection (${selected.size})`}</Button>
			</div>
		</LibraryDialog>
	);
}
