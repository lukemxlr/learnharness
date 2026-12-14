import * as fs from "node:fs";
import { stores } from "./stores.ts";
import { syncChatLibraryAccessWithGoal } from "./goals.ts";
import { createGoalMaterialTools } from "./goal-material-tools.ts";
import { expandLibraryRefsToMaterialSources, expandSessionLibraryAccessToMaterialSources, extractReadableTextForLibraryPath, isPlainTextLibraryEntry, resolveLibraryEntryById } from "./library.ts";
import { MAX_DOCUMENT_FILE_BYTES } from "./plugin-documents.ts";

interface SourceRequest { kind: string; id: string; libraryId?: string }
interface CardSource extends SourceRequest {
	label: string;
	subject?: string;
	goalId?: string;
	competencyIds?: string[];
	files?: { id: string; label: string }[];
	sha256?: string;
}

// Resolve IDs again on save, confirmation and retry. Never accept a path or a grant from the client.
export function flashcardSource({ kind, id, libraryId }: SourceRequest): CardSource {
	if (typeof id !== "string" || !id.trim()) throw new Error("Missing card source.");
	if (kind === "topic" || kind === "watchpoint") {
		if (libraryId !== undefined) throw new Error("Choose a file in the Study Library.");
		if (kind === "topic") {
			const c = stores.learnerStore.listCompetencies().find(c => c.id === id && !c.archived && !c.mergedIntoId);
			if (c) return { kind, id, label: c.title, subject: c.subject, competencyIds: [c.id],
				...(c.goalIds.length === 1 ? { goalId: c.goalIds[0] } : {}) };
		} else {
			const w = stores.learnerStore.listWatchpoints().find(w => w.id === id && w.status === "active" && w.missClass === "cue");
			if (w) return { kind, id, label: w.title, subject: w.subject, competencyIds: w.competencyIds };
		}
		throw new Error("This learning target is no longer active.");
	}
	let source: CardSource;
	if (kind === "session") {
		const chat = stores.chatStore.getChat(id);
		if (!chat) throw new Error("Session no longer available.");
		const ctx = chat.learningContext;
		source = { kind, id, label: ctx?.topic || chat.title || "Session", subject: ctx?.subject,
			goalId: ctx?.goalId, competencyIds: ctx?.competencyIds };
		const files = expandSessionLibraryAccessToMaterialSources(syncChatLibraryAccessWithGoal(chat));
		if (libraryId === undefined) return { ...source, files: files.map(f => ({ id: f.sourceId, label: f.displayName })) };
		if (!files.some(f => f.sourceId === libraryId)) throw new Error("Session has no access to this file.");
	} else if (kind === "library" && (libraryId === undefined || libraryId === id)) {
		libraryId = id;
		source = { kind, id, label: "" };
	} else throw new Error("Invalid card source.");
	const file = resolveLibraryEntryById(libraryId);
	if (!file || file.entry.kind !== "file" || !file.entry.sha256) throw new Error("Library file unavailable.");
	return { ...source, libraryId, label: file.entry.relPath, sha256: file.entry.sha256 };
}

export async function readFlashcardFile(request: SourceRequest) {
	const source = flashcardSource(request);
	const file = source.libraryId && resolveLibraryEntryById(source.libraryId);
	if (!file || file.entry.sha256 !== source.sha256) throw new Error("Select an available Library file.");
	const { entry, absPath } = file;
	if ((entry.sizeBytes ?? 0) > MAX_DOCUMENT_FILE_BYTES) throw new Error("Too big. Max 25 MiB.");
	const image = entry.mimeType?.startsWith("image/");
	const doc = image ? { text: "", visualPages: [1], header: "Image source" } : isPlainTextLibraryEntry(entry)
		? { text: fs.readFileSync(absPath, "utf8"), header: "" }
		: await extractReadableTextForLibraryPath(absPath);
	const visualOnly = !doc?.text.trim() || doc.text.startsWith("(No extractable text found");
	if (!doc || (visualOnly && !doc.visualPages?.length)) {
		throw new Error("No readable text. Check the original and create a card manually.");
	}
	if (flashcardSource(request).sha256 !== source.sha256) throw new Error("Library file changed.");
	return { source, name: entry.name, markdown: visualOnly ? "Visual source only." : doc.text,
		visualOnly, visualPages: doc.visualPages, notices: doc.header ? [doc.header] : [] };
}

// Only the core Flashcards backend supplies this reference, never a path or a client grant.
export function flashcardWorkerMaterial(input: unknown) {
	const ref = (input as { material?: CardSource } | null)?.material;
	if (!ref) return;
	const authorize = () => {
		const current = flashcardSource(ref);
		if (!ref.libraryId || !ref.sha256 || current.libraryId !== ref.libraryId || current.sha256 !== ref.sha256) {
			throw new Error("Library file changed or access was revoked.");
		}
	};
	authorize();
	return { authorize, tools(supportsVision: boolean) {
		const sources = expandLibraryRefsToMaterialSources([{ id: ref.libraryId!, kind: "file" }]);
		const read = createGoalMaterialTools(sources, { supportsVision }).read_material_pages!;
		return [{ ...read, execute: async (...args: Parameters<typeof read.execute>) => {
			authorize();
			const result = await read.execute(...args);
			authorize();
			return result;
		} }];
	} };
}
