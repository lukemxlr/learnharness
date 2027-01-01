"use client";

import { useEffect, useState } from "react";
import { FolderOpenIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DEFAULT_SESSION_LIBRARY_ACCESS, type LibraryRef, type SessionLibraryAccess } from "@/src/core";
import { LibraryDialog, LibraryPicker, libraryRequest } from "./library-picker";

export function SessionLibraryControl({ chatId, initialAccess = DEFAULT_SESSION_LIBRARY_ACCESS, initialAmbiguousIds = [], onChange }: {
	chatId: string;
	initialAccess?: SessionLibraryAccess;
	initialAmbiguousIds?: string[];
	onChange?: (access: SessionLibraryAccess) => void;
}) {
	const [access, setAccess] = useState(initialAccess);
	useEffect(() => { setAccess(initialAccess); }, [initialAccess]);
	const [ambiguousIds, setAmbiguousIds] = useState(initialAmbiguousIds);
	const [open, setOpen] = useState(false);
	const [ready, setReady] = useState(false);
	useEffect(() => setReady(true), []);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState("");
	const [refs, setRefs] = useState<LibraryRef[]>(() => initialAccess.allowedIds.map((id) => ({ id, kind: id.startsWith("lib_d_") ? "folder" : "file" })));
	async function save(next: SessionLibraryAccess) {
		setSaving(true);
		setError("");
		try {
			const result = await libraryRequest<{ libraryAccess: SessionLibraryAccess }>(`/api/chats/${encodeURIComponent(chatId)}`, {
				method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ libraryAccess: next }),
			});
			setAccess(result.libraryAccess);
			onChange?.(result.libraryAccess);
			// An explicit save is the conscious decision: paused legacy grants are
			// either re-selected above or stay unselected like any other file.
			setAmbiguousIds([]);
		} finally {
			setSaving(false);
		}
	}
	const summary = access.mode === "all" ? "All" : access.mode === "off" ? "Off" : `${access.allowedIds.length} item${access.allowedIds.length === 1 ? "" : "s"}`;
	return (
		<>
			<Button variant="ghost" size="sm" type="button" disabled={!ready} className="min-h-11 min-w-11 gap-1.5 font-sans text-xs text-muted-foreground" aria-label={`Library access: ${summary}`} onClick={() => setOpen(true)}>
				<FolderOpenIcon className="size-3.5" /> <span className="max-sm:sr-only">Library: {summary}</span>
			</Button>
			{open && <LibraryDialog title="Session Library access" onClose={() => { if (!saving) setOpen(false); }}>
				<fieldset disabled={saving} className="space-y-1">
					<legend className="mb-2 text-sm text-muted-foreground">Choose what your tutor can read starting with your next message.</legend>
					{([["selected", "Selected materials only"], ["all", "Entire Study Library"], ["off", "Off"]] as const).map(([mode, label]) => (
						<label key={mode} className="flex min-h-11 items-center gap-3 px-2 text-sm">
							<input type="radio" name="study-library-access" checked={access.mode === mode} onChange={() => {
								void save({ ...access, mode }).catch((err: Error) => setError(err.message));
							}} className="accent-primary" />
							{label}
						</label>
					))}
					{access.mode === "selected" && ambiguousIds.length > 0 && (
						<p role="status" className="text-sm text-muted-foreground">
							Previously available materials ({ambiguousIds.length}) are paused until you allow them again — re-select them below.
						</p>
					)}
					{access.mode === "selected" && <LibraryPicker value={refs} label="Edit shared materials" onChange={async (selected) => {
						await save({ mode: "selected", allowedIds: selected.map((ref) => ref.id) });
						setRefs(selected);
					}} />}
				</fieldset>
				{error && <p role="alert" className="mt-3 text-sm text-destructive">{error}</p>}
				<div className="mt-4 flex justify-end"><Button type="button" variant="outline" disabled={saving} onClick={() => setOpen(false)}>Done</Button></div>
			</LibraryDialog>}
		</>
	);
}
