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
	const practicePrefix = root + ":practice:";
	return {
		...draftSlot(storage, owner, root, now),
		practice(id: string) {
			return practiceSlot(storage, owner, practicePrefix + encodeURIComponent(id), now);
		},
		retainPractice(active: string | null, parked: readonly string[] = []) {
			if (!storage) return;
			const keep = new Set([...parked, ...(active ? [active] : [])].map(id => practicePrefix + encodeURIComponent(id)));
			try {
				for (let i = storage.length - 1; i >= 0; i--) {
					const key = storage.key(i);
					if (key?.startsWith(practicePrefix) && !keep.has(key)) storage.removeItem(key);
				}
			} catch { /* Tab storage can be blocked. */ }
		},
		field(kind: "side" | "answer" | "images" | "reading" | "attempt", id: string) {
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
type Revisions = Pick<PracticeSnapshot, "textRevision" | "attachmentRevision">;
const practiceListeners = new Set<(store: Storage, key: string, sent: Revisions) => void>();

function matchingParts(sent: Revisions, current: Revisions) {
	return {
		text: !!sent.textRevision && sent.textRevision === current.textRevision,
		attachments: !!sent.attachmentRevision && sent.attachmentRevision === current.attachmentRevision,
	};
}

function practiceSlot(storage: Storage | undefined, owner: string, key: string, now: () => number) {
	// A restored dock can outlive the storage TTL. Keep only the revisions
	// it actually displays, independently for text and attachments.
	const live: Revisions = {};
	const listeners = new Set<(parts: AcceptedParts) => void>();
	function notify(store: Storage, target: string, sent: Revisions) {
		if (store !== storage || target !== key) return;
		const parts = matchingParts(sent, live);
		if (!parts.text && !parts.attachments) return;
		if (parts.text) delete live.textRevision;
		if (parts.attachments) delete live.attachmentRevision;
		for (const listener of listeners) listener(parts);
	}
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
			const value = current();
			live.textRevision = value.textRevision;
			live.attachmentRevision = value.attachmentRevision;
			return value;
		},
		saveText(text: string) {
			const prev = current();
			if (privatePath(text)) text = "";
			live.textRevision = prev.textRevision;
			if (prev.text === text) return;
			live.textRevision = crypto.getRandomValues(new Uint32Array(4)).join("-");
			write({ ...prev, text, saved: now(), textRevision: live.textRevision });
		},
		saveAttachments(items: readonly AttachmentRef[]) {
			const prev = current();
			let attachments: AttachmentRef[];
			try { attachments = parseAttachmentRefArray(items); } catch { attachments = []; }
			live.attachmentRevision = prev.attachmentRevision;
			if (JSON.stringify(prev.attachments) === JSON.stringify(attachments)) return;
			live.attachmentRevision = crypto.getRandomValues(new Uint32Array(4)).join("-");
			write({ ...prev, attachments, saved: now(), attachmentRevision: live.attachmentRevision });
		},
		onAccepted(listener: (parts: AcceptedParts) => void) {
			listeners.add(listener);
			practiceListeners.add(notify);
			return () => {
				listeners.delete(listener);
				if (!listeners.size) practiceListeners.delete(notify);
			};
		},
		accept(sent: PracticeSnapshot) {
			if (!storage) return;
			const prev = entry();
			const { text, attachments } = matchingParts(sent, prev ?? {});
			if (prev && (text || attachments)) write({
				...prev,
				...(text && { text: "", textRevision: "" }),
				...(attachments && { attachments: [], attachmentRevision: "" }),
			});
			for (const notify of practiceListeners) notify(storage, key, { textRevision: sent.textRevision, attachmentRevision: sent.attachmentRevision });
		},
	};
}
