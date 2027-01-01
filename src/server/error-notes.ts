import { getAppDb, withAppTransaction } from "../store/sqlite/db.ts";
import { noteInput, putErrorNote, readErrorNotes } from "../store/sqlite/error-notes.ts";
import { resolveLibraryEntryById } from "./library.ts";
import { stores } from "./stores.ts";

export function listErrorNotes() {
	return readErrorNotes(getAppDb());
}

export function saveErrorNote(value:unknown) {
	const parsed = noteInput.safeParse(value);
	if (!parsed.success) throw new Error("Check task, causes and attachments.");
	const {fileIds,updatedAt, ...fields} = parsed.data;
	if (fields.evidenceId && !stores.learnerStore.readEvidence().some(e=>e.id===fields.evidenceId))
		throw new Error("The original attempt is unavailable.");
	const files = [...new Set(fileIds)].map(id=>{
		const file = resolveLibraryEntryById(id)?.entry;
		if (file?.kind !== "file") throw new Error("Select an available library file.");
		return {id,kind:"file" as const,labelSnapshot:file.relPath};
	});
	const note = {...fields, causes:[...new Set(fields.causes)], files,
		updatedAt:new Date(Math.max(Date.now(), updatedAt ? Date.parse(updatedAt)+1 : 0)).toISOString()};
	return withAppTransaction(db=>putErrorNote(db,note,updatedAt)) ? note : null;
}
