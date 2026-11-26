"use client";

import { useState } from "react";
import { ATTACHMENT_INPUT_ACCEPT, type AttachmentRef } from "@/src/core";
import type { LibraryRef } from "@/src/core";
import { Button } from "@/components/ui/button";
import { uploadAttachmentFile } from "@/components/attachment-staging";
import { LibraryPicker } from "./library-picker";

export function ExamMaterialPicker({ refs, setRefs, attachments, setAttachments, disabled, onUploading }: {
	refs: LibraryRef[];
	setRefs: (refs: LibraryRef[]) => void;
	attachments: AttachmentRef[];
	setAttachments: (attachments: AttachmentRef[]) => void;
	disabled?: boolean;
	onUploading: (busy: boolean) => void;
}) {
	const [error, setError] = useState("");
	return (
		<div className="space-y-2">
			<div className="flex flex-wrap items-center gap-2">
				<LibraryPicker value={refs} onChange={setRefs} />
				<label className="inline-flex min-h-11 cursor-pointer items-center rounded-md border px-3 text-sm hover:bg-accent focus-within:ring-2 focus-within:ring-ring">
					Upload materials
					<input className="sr-only" aria-label="Upload exam materials" type="file" multiple accept={ATTACHMENT_INPUT_ACCEPT} disabled={disabled} onChange={async (event) => {
						const files = Array.from(event.target.files ?? []);
						event.target.value = "";
						if (!files.length) return;
						setError("");
						onUploading(true);
						const uploaded = new Map(attachments.map((file) => [file.id, file]));
						try {
							for (const file of files) {
								const ref = await uploadAttachmentFile(file);
								uploaded.set(ref.id, ref);
							}
						} catch (err) {
							setError(err instanceof Error ? err.message : "Could not upload materials.");
						} finally {
							setAttachments([...uploaded.values()]);
							onUploading(false);
						}
					}} />
				</label>
			</div>
			{error && <p role="alert" className="text-sm text-destructive">{error}</p>}
			{attachments.length > 0 && <ul className="flex flex-wrap gap-2">
				{attachments.map((file) => <li key={file.id}><Button variant="outline" size="sm" type="button" aria-label={`Remove ${file.filename}`} onClick={() => setAttachments(attachments.filter((item) => item.id !== file.id))} disabled={disabled}>{file.filename} ×</Button></li>)}
			</ul>}
		</div>
	);
}
