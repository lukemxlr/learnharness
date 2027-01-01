"use client";

import { useState } from "react";
import { ATTACHMENT_INPUT_ACCEPT, type AttachmentRef } from "@/src/core";
import type { LibraryRef, LibraryUploadResult } from "@/src/core";
import { Button } from "@/components/ui/button";
import { LibraryPicker, studyPlanFolderPath, toLibraryRef } from "./library-picker";

export function ExamMaterialPicker({ refs, setRefs, attachments, setAttachments, disabled, onUploading, goalTitle, errorNote }: {
	errorNote?: boolean;
	refs: LibraryRef[];
	setRefs: (refs: LibraryRef[]) => void;
	attachments: AttachmentRef[];
	setAttachments: (attachments: AttachmentRef[]) => void;
	disabled?: boolean;
	onUploading: (busy: boolean) => void;
	goalTitle?: string;
}) {
	const [error, setError] = useState("");
	return (
		<div className="space-y-2">
			<div className="flex flex-wrap items-center gap-2">
				<LibraryPicker value={refs} onChange={setRefs} disabled={disabled} />
				<label className="inline-flex min-h-11 cursor-pointer items-center rounded-md border px-3 text-sm hover:bg-accent focus-within:ring-2 focus-within:ring-ring">
					Upload materials
					<input className="sr-only" aria-label={errorNote ? "Upload photo or document" : "Upload exam materials"} type="file" multiple accept={ATTACHMENT_INPUT_ACCEPT} disabled={disabled} onChange={async (event) => {
						const files = Array.from(event.target.files ?? []);
						event.target.value = "";
						if (!files.length) return;
						setError("");
						onUploading(true);
						const merged = [...refs];
						const seen = new Set(merged.map((ref) => ref.id));
						const skippedNotices: string[] = [];
						try {
							for (const file of files) {
								const form = new FormData();
								form.append("file", file);
								form.append("folderPath", errorNote ? "Error notes" : goalTitle !== undefined ? studyPlanFolderPath(goalTitle) : "Practice Exams");
								form.append("conflictPolicy", "preserve");
								const res = await fetch("/api/library/upload", { method: "POST", body: form });
								if (!res.ok) {
									const errPayload = (await res.json().catch(() => ({}))) as { error?: string };
									throw new Error(errPayload.error ?? "Could not upload materials.");
								}
								const result = (await res.json()) as LibraryUploadResult;
								for (const entry of [...result.added, ...(result.reused ?? []), ...result.updated]) {
									const ref = toLibraryRef(entry);
									if (!seen.has(ref.id)) {
										seen.add(ref.id);
										merged.push(ref);
									}
								}
								for (const skipped of result.skipped ?? []) {
									skippedNotices.push(`Could not add ${skipped.path}: ${skipped.reason}.`);
								}
							}
							if (skippedNotices.length > 0) setError(skippedNotices.join(" "));
						} catch (err) {
							const message = err instanceof Error ? err.message : "Could not upload materials.";
							setError(skippedNotices.length > 0 ? `${message} ${skippedNotices.join(" ")}` : message);
						} finally {
							setRefs(merged);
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
