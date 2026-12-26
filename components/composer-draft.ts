import { parseFilePaths, parseAttachmentRefArray, type AttachmentRef } from "@/src/core";

export const DRAFT_TTL = 60 * 60 * 1000;
const prefix = "lh:composer:v1:";
export const DRAFT_LOGOUT = "lh:composer:logout";

function currentTab() {
	try { return window.sessionStorage; } catch { return undefined; }
}

function privatePath(text: string) {
	// Never restore a partial message with a missing file reference.
	return parseFilePaths(text).some(part => part.kind === "path")
		|| /(?:file:\/\/|\b[a-z]:[\\/]|\\\\[^\\]+\\|(?:^|[\s("'=])(?:~\/|\/[^/\s]))/im.test(text);
}

function decode(raw: string | null, now: number) {
	if (!raw) return;
	try {
		const entry = JSON.parse(raw);
		if (typeof entry?.text === "string" && typeof entry.revision === "string"
			&& Number.isFinite(entry.saved) && entry.saved <= now && now - entry.saved < DRAFT_TTL
			&& !privatePath(entry.text)) return {
				text: entry.text as string, revision: entry.revision as string,
				images: entry.images === undefined ? [] : parseAttachmentRefArray(entry.images, ["image"]),
			};
	} catch { /* Invalid drafts are discarded. */ }
}

function prune(storage?: Storage, keep?: string, now = Date.now()) {
	if (!storage) return;
	try {
		for (let i = storage.length - 1; i >= 0; i--) {
			const key = storage.key(i);
			if (key?.startsWith(prefix) && (!keep || !key.startsWith(keep) || !(key.includes(":practice:") ? decodePractice : decode)(storage.getItem(key), now))) {
				storage.removeItem(key);
			}
		}
	} catch { /* A blocked browser store must not prevent editing. */ }
}

export function clearComposerDrafts(storage = currentTab()) {
	prune(storage);
}

export function signOutComposerDrafts() {
	clearComposerDrafts();
	// Other tabs have separate sessionStorage. Signal logout without sharing text.
	try { window.localStorage.setItem(DRAFT_LOGOUT, String(Date.now())); } catch { /* local-only */ }
}

export function composerDraft(scope: string, chatId: string, storage = currentTab(), now = Date.now) {
	const owner = prefix + encodeURIComponent(scope) + ":";
	const root = owner + encodeURIComponent(chatId);
	return {
		...draftSlot(storage, owner, root, now),
		practice(id: string) {
			return practiceSlot(storage, owner, root + ":practice:" + encodeURIComponent(id), now);
		},
		field(kind: "side" | "answer" | "images", id: string) {
			return draftSlot(storage, owner, root + ":" + kind + ":" + encodeURIComponent(id), now);
		},
	};
}

function draftSlot(storage: Storage | undefined, owner: string, key: string, now: () => number) {
	function entry() {
		try { return decode(storage?.getItem(key) ?? null, now()); } catch { return undefined; }
	}
	function discard() {
		try { storage?.removeItem(key); } catch { /* unavailable */ }
	}
	function write(text: string, images?: readonly AttachmentRef[]) {
		if (!storage || (!text.trim() && !images?.length) || privatePath(text)) return discard();
		try {
			const revision = crypto.getRandomValues(new Uint32Array(4)).join("-");
			storage.setItem(key, JSON.stringify({ text, images, saved: now(), revision }));
		} catch { discard(); }
	}
	return {
		discard,
		images() {
			prune(storage, owner, now());
			return entry()?.images ?? [];
		},
		saveImages(images: readonly AttachmentRef[]) {
			try { write("", parseAttachmentRefArray(images, ["image"])); } catch { discard(); }
		},
		read() {
			prune(storage, owner, now());
			return entry()?.text ?? "";
		},
		save: (text: string) => write(text),
		revision: () => entry()?.revision,
		accept(revision: string | undefined) {
			if (revision && entry()?.revision === revision) discard();
		},
	};
}

type PracticeSnapshot = {
	text: string;
	attachments: readonly AttachmentRef[];
	textRevision?: string;
	attachmentRevision?: string;
};
export type PracticeDraftSlot = ReturnType<typeof practiceSlot>;

function decodePractice(raw: string | null, now: number) {
	if (!raw) return;
	try {
		const value = JSON.parse(raw);
		if (!Number.isFinite(value.saved) || value.saved > now || now - value.saved >= DRAFT_TTL
			|| typeof value.text !== "string" || privatePath(value.text)
			|| typeof value.textRevision !== "string" || typeof value.attachmentRevision !== "string") return;
		return {
			saved: value.saved as number, text: value.text as string,
			attachments: parseAttachmentRefArray(value.attachments),
			textRevision: value.textRevision as string, attachmentRevision: value.attachmentRevision as string,
		};
	} catch { return; }
}

// A POST can finish after the chat has been remounted in this tab.
// Only report the parts actually retired, never the draft contents.
type AcceptedParts = { text: boolean; attachments: boolean };
const practiceListeners = new Set<(store: Storage, key: string, parts: AcceptedParts) => void>();

function practiceSlot(storage: Storage | undefined, owner: string, key: string, now: () => number) {
	function entry() {
		try { return decodePractice(storage?.getItem(key) ?? null, now()); } catch { return; }
	}
	function discard() {
		try { storage?.removeItem(key); } catch { /* Storage is optional. */ }
	}
	function write(value: NonNullable<ReturnType<typeof entry>>) {
		if (!value.text.trim() && !value.attachments.length) return discard();
		try { storage?.setItem(key, JSON.stringify(value)); } catch { discard(); }
	}
	function current() {
		return entry() ?? { text: "", attachments: [], textRevision: "", attachmentRevision: "", saved: now() };
	}
	return {
		discard,
		read(): PracticeSnapshot {
			prune(storage, owner, now());
			return current();
		},
		saveText(text: string) {
			const prev = current();
			if (privatePath(text)) text = "";
			if (prev.text === text) return;
			write({ ...prev, text, saved: now(), textRevision: crypto.getRandomValues(new Uint32Array(4)).join("-") });
		},
		saveAttachments(items: readonly AttachmentRef[]) {
			const prev = current();
			let attachments: AttachmentRef[];
			try { attachments = parseAttachmentRefArray(items); } catch { attachments = []; }
			if (JSON.stringify(prev.attachments) === JSON.stringify(attachments)) return;
			write({ ...prev, attachments, saved: now(), attachmentRevision: crypto.getRandomValues(new Uint32Array(4)).join("-") });
		},
		onAccepted(listener: (parts: AcceptedParts) => void) {
			const notify = (store: Storage, target: string, parts: AcceptedParts) => {
				if (store === storage && target === key) listener(parts);
			};
			practiceListeners.add(notify);
			return () => { practiceListeners.delete(notify); };
		},
		accept(sent: PracticeSnapshot) {
			const prev = entry();
			if (!prev) return;
			const text = !!sent.textRevision && sent.textRevision === prev.textRevision;
			const attachments = !!sent.attachmentRevision && sent.attachmentRevision === prev.attachmentRevision;
			if (!storage || (!text && !attachments)) return;
			write({
				...prev,
				...(text && { text: "", textRevision: "" }),
				...(attachments && { attachments: [], attachmentRevision: "" }),
			});
			for (const notify of practiceListeners) notify(storage, key, { text, attachments });
		},
	};
}
