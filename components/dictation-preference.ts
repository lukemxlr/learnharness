"use client";

import { useSyncExternalStore } from "react";
import {
	FACTORY_SETTINGS, isDictationLanguage, sanitizeUserSettings,
	type DictationLanguage, type UserSettings,
} from "@/src/core";
import { notifySettingsSaved, onSettingsSaved } from "@/components/settings-signal";

const INITIAL = {
	language: undefined as DictationLanguage | undefined,
	/** The dictation server ("" = Deepgram). The section is written whole,
	 *  so a language change must carry it along, and vice versa. */
	serverUrl: "",
	/** Insert phrases as they arrive (see DictationSettings.liveInsert). */
	liveInsert: false,
	saving: false,
	error: null as string | null,
	/** Which field the last failed save was for. */
	errorFor: null as "language" | "server" | "live" | null,
};

/** One confirmed preference and one write in flight, shared by every surface.
 * The factory keeps transport tests isolated without a second persistence path.
 */
export function createDictationLanguageStore(request: typeof fetch, saved: () => void = () => {}) {
	let snapshot = INITIAL;
	let reading: Promise<DictationLanguage> | null = null;
	let writing: Promise<boolean> | null = null;
	let revision = 0;
	let needsRead = true;
	const listeners = new Set<() => void>();
	const publish = (patch: Partial<typeof INITIAL>) => {
		snapshot = { ...snapshot, ...patch };
		for (const listener of listeners) listener();
	};

	function load(refresh = false): Promise<DictationLanguage> {
		if (writing) return getLanguage();
		if (reading && !refresh) return reading;
		if (!refresh && !needsRead && snapshot.language !== undefined) return Promise.resolve(snapshot.language);
		const version = ++revision;
		needsRead = true;
		reading = Promise.resolve().then(async () => {
			try {
				const res = await request("/api/settings");
				if (!res.ok) throw new Error();
				const body = await res.json() as { settings: UserSettings | null };
				if (!("settings" in body)) throw new Error();
				const record = sanitizeUserSettings(body.settings);
				if (body.settings !== null && record === null) throw new Error();
				if (version !== revision) return getLanguage();
				const language = record?.dictation?.language ?? FACTORY_SETTINGS.dictation.language;
				needsRead = false;
				publish({ language, serverUrl: record?.dictation?.serverUrl ?? "", liveInsert: record?.dictation?.liveInsert ?? false, error: null });
				return language;
			} catch {
				if (version !== revision) return getLanguage();
				const message = "Could not load dictation language. Try again.";
				publish({ error: message });
				throw new Error(message);
			} finally {
				if (version === revision) reading = null;
			}
		});
		return reading;
	}

	function save(language: DictationLanguage): Promise<boolean> {
		return write({ language, serverUrl: snapshot.serverUrl, liveInsert: snapshot.liveInsert }, "language", "Could not save dictation language. Try again.");
	}

	function saveServerUrl(serverUrl: string): Promise<boolean> {
		if (snapshot.language === undefined) return Promise.resolve(false);
		return write({ language: snapshot.language, serverUrl: serverUrl.trim(), liveInsert: snapshot.liveInsert }, "server", "Could not save the dictation server. Use an http:// or https:// URL.");
	}

	function saveLiveInsert(liveInsert: boolean): Promise<boolean> {
		if (snapshot.language === undefined) return Promise.resolve(false);
		return write({ language: snapshot.language, serverUrl: snapshot.serverUrl, liveInsert }, "live", "Could not save the live dictation setting. Try again.");
	}

	function write(section: { language: DictationLanguage; serverUrl: string; liveInsert: boolean }, field: "language" | "server" | "live", failure: string): Promise<boolean> {
		// A different selection must never inherit the previous write's success.
		if (writing || snapshot.language === undefined) return Promise.resolve(false);
		revision++;
		reading = null;
		writing = Promise.resolve().then(async () => {
			try {
				const res = await request("/api/settings/dictation", {
					method: "PUT", headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						language: section.language,
						...(section.serverUrl ? { serverUrl: section.serverUrl } : {}),
						...(section.liveInsert ? { liveInsert: true } : {}),
					}),
				});
				if (!res.ok) throw new Error();
				const body = await res.json() as { settings: UserSettings };
				const confirmed = body.settings?.dictation?.language;
				if (!isDictationLanguage(confirmed)) throw new Error();
				needsRead = false;
				publish({ language: confirmed, serverUrl: body.settings?.dictation?.serverUrl ?? "", liveInsert: body.settings?.dictation?.liveInsert ?? false, error: null });
				saved();
				return true;
			} catch {
				publish({ error: failure, errorFor: field });
				return false;
			} finally {
				writing = null;
				publish({ saving: false });
			}
		});
		publish({ saving: true, error: null });
		return writing;
	}

	async function getLanguage(): Promise<DictationLanguage> {
		for (;;) {
			if (writing) await writing;
			else if (reading) await reading;
			else if (needsRead || snapshot.language === undefined) await load();
			else return snapshot.language;
		}
	}

	return {
		load, save, saveServerUrl, saveLiveInsert, getLanguage,
		getSnapshot: () => snapshot,
		getServerSnapshot: () => INITIAL,
		subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
	};
}

let announcingSave = false;
const store = createDictationLanguageStore((...args) => fetch(...args), () => {
	// All our readers already received the confirmed PUT response. Keep the
	// repo's notification contract without depending on a redundant GET.
	announcingSave = true;
	try { notifySettingsSaved("dictation"); } finally { announcingSave = false; }
});
let readers = 0;
let stopSignals: (() => void) | undefined;

function subscribe(listener: () => void) {
	const off = store.subscribe(listener);
	if (readers++ === 0) {
		stopSignals = onSettingsSaved((section) => {
			if (section === "dictation" && !announcingSave) void store.load(true).catch(() => {});
		});
		// A confirmed preference lives for the window, not the page. Navigation
		// and reopening Settings must not add a new network failure point.
		void store.getLanguage().catch(() => {});
	}
	return () => { off(); if (--readers === 0) { stopSignals?.(); stopSignals = undefined; } };
}

/** The confirmed live-insert preference (read after getLanguage() resolves). */
const getLiveInsert = () => store.getSnapshot().liveInsert;

export function useDictationLanguage() {
	const snapshot = useSyncExternalStore(subscribe, store.getSnapshot, store.getServerSnapshot);
	return { ...snapshot, load: store.load, save: store.save, saveServerUrl: store.saveServerUrl, saveLiveInsert: store.saveLiveInsert, getLanguage: store.getLanguage, getLiveInsert };
}
