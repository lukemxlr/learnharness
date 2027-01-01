import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";

export const errorPrefix = "error_note:";
const text = z.string().trim().min(1);
export const noteInput = z.object({
	id:z.string().uuid(), task:text.max(30000), correction:z.string().trim().max(30000).default(""),
	causes:z.array(text.max(120)).max(50).default([]),
	evidenceId:text.optional(), updatedAt:text.optional(),
	fileIds:z.array(text).max(20).default([]),
});
export const storedNote = noteInput.omit({fileIds:true}).extend({
	updatedAt:text, files:z.array(z.object({id:text, kind:z.literal("file"),labelSnapshot:text})).max(20),
});

export function readErrorNotes(db: DatabaseSync) {
	return db.prepare("SELECT payload_json FROM kv_state WHERE key >= ? AND key < ? ORDER BY updated_at DESC")
		.all(errorPrefix,"error_note;").map(row=>storedNote.parse(JSON.parse(String(row.payload_json))));
}

export function putErrorNote(db: DatabaseSync, value:z.infer<typeof storedNote>, expected?:string) {
	const key = errorPrefix + value.id;
	const payload = JSON.stringify(storedNote.parse(value));
	const result = expected ? db.prepare("UPDATE kv_state SET payload_json=?,updated_at=? WHERE key=? AND updated_at=?")
		.run(payload,value.updatedAt,key,expected) :
		db.prepare("INSERT OR IGNORE INTO kv_state (key,updated_at,payload_json) VALUES (?,?,?)").run(key,value.updatedAt,payload);
	return result.changes === 1;
}
