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
			if (key?.startsWith(prefix) && (!keep || !key.startsWith(keep) || !decode(storage.getItem(key), now))) {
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
