"use client";

import { useNotifyHub } from "../server-events.tsx";
import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import {
	createEmptyPersonalProfile,
	sanitizePersonalProfile,
	type PersonalLearningProfile,
	type PersonalProfileSection,
} from "@/src/core";

export const PERSONAL_PROFILE_CHANGED_EVENT = "lh:personal-profile-changed";
const PERSONAL_PROFILE_SYNC_KEY = "lh:personal-profile-sync:v1";

interface PersonalProfileStoreSnapshot {
	loaded: boolean;
	profile: PersonalLearningProfile;
	tutorContextActive: boolean;
	error: string | null;
}

const SERVER_SNAPSHOT: PersonalProfileStoreSnapshot = {
	loaded: false,
	profile: createEmptyPersonalProfile(),
	tutorContextActive: false,
	error: null,
};

let snapshot: PersonalProfileStoreSnapshot = SERVER_SNAPSHOT;
const listeners = new Set<() => void>();
let inFlightLoad: Promise<void> | null = null;
let pendingWrites = 0;
let writeGeneration = 0;
let readSequence = 0;
let lastDeletedAllAtMs = 0;
let writeQueue: Promise<unknown> = Promise.resolve();
let attachedWindow: Window | null = null;

function emitStore() {
	for (const listener of listeners) listener();
}

function timestampMs(iso: string | null): number {
	if (!iso) return 0;
	const ms = Date.parse(iso);
	return Number.isNaN(ms) ? 0 : ms;
}

function broadcastChange(profile: PersonalLearningProfile) {
	if (typeof window === "undefined") return;
	window.dispatchEvent(new CustomEvent(PERSONAL_PROFILE_CHANGED_EVENT, { detail: profile }));
	try {
		window.localStorage?.setItem(
			PERSONAL_PROFILE_SYNC_KEY,
			JSON.stringify({ updatedAt: profile.updatedAt, ts: Date.now() }),
		);
	} catch {
		// localStorage may be unavailable in restricted contexts.
	}
}

function setSnapshot(next: PersonalProfileStoreSnapshot, broadcast = false) {
	snapshot = next;
	emitStore();
	if (broadcast) {
		broadcastChange(next.profile);
	}
}

function ensureWindowListener() {
	if (typeof window === "undefined" || attachedWindow === window) return;
	attachedWindow = window;
	window.addEventListener(PERSONAL_PROFILE_CHANGED_EVENT, (event: Event) => {
		if (pendingWrites > 0) return;
		const detail = (event as CustomEvent<unknown>).detail;
		if (!detail || typeof detail !== "object") return;
		const nextProfile = sanitizePersonalProfile(detail);
		if (JSON.stringify(nextProfile) === JSON.stringify(snapshot.profile) && snapshot.loaded) return;
		snapshot = {
			loaded: true,
			profile: nextProfile,
			tutorContextActive: false,
			error: null,
		};
		emitStore();
	});
	window.addEventListener("storage", (event: StorageEvent) => {
		if (event.key === PERSONAL_PROFILE_SYNC_KEY || event.key === null) {
			void loadPersonalProfileClient(true);
		}
	});
}

export function hydratePersonalProfile(profile: PersonalLearningProfile): void {
	if (pendingWrites > 0) return;
	const clean = sanitizePersonalProfile(profile);
	if (snapshot.loaded) {
		const currentFreshnessMs = Math.max(timestampMs(snapshot.profile.updatedAt), lastDeletedAllAtMs);
		// Only let SSR hydrate over an already-loaded client store when strictly newer than both last saved & last delete-all.
		if (timestampMs(clean.updatedAt) <= currentFreshnessMs) return;
		if (JSON.stringify(snapshot.profile) === JSON.stringify(clean)) return;
	}
	// Invalidate any older in-flight GET so it cannot revert this newer SSR hydration.
	writeGeneration += 1;
	readSequence += 1;
	snapshot = {
		loaded: true,
		profile: clean,
		tutorContextActive: false,
		error: null,
	};
	emitStore();
}

export function loadPersonalProfileClient(force = false): Promise<void> {
	if (inFlightLoad && !force) return inFlightLoad;
	const myReadSeq = ++readSequence;
	const startWriteGen = writeGeneration;
	const req = (async () => {
		try {
			const res = await fetch("/api/learner/profile", { cache: "no-store" });
			if (!res.ok) return;
			const data = (await res.json()) as { profile?: unknown; tutorContextActive?: boolean };
			// Discard stale GETs if any write started/completed in the meantime or a newer GET superseded this one.
			if (pendingWrites > 0 || startWriteGen !== writeGeneration || myReadSeq !== readSequence) return;
			setSnapshot({
				loaded: true,
				profile: sanitizePersonalProfile(data.profile),
				tutorContextActive: data.tutorContextActive === true,
				error: null,
			});
		} catch {
			// Stay calm when offline or unauthenticated.
		}
	})();
	inFlightLoad = req;
	void req.finally(() => {
		if (inFlightLoad === req) inFlightLoad = null;
	});
	return req;
}

export async function savePersonalProfileClient(
	next: PersonalLearningProfile,
): Promise<{ ok: true; profile: PersonalLearningProfile } | { ok: false; error: string }> {
	pendingWrites += 1;
	writeGeneration += 1;
	const task = writeQueue.then(async () => {
		try {
			const res = await fetch("/api/learner/profile", {
				method: "PUT",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(next),
			});
			const data = (await res.json().catch(() => ({}))) as {
				profile?: unknown;
				tutorContextActive?: boolean;
				error?: string;
			};
			if (!res.ok) {
				const err = data.error ?? "Could not save learning profile.";
				setSnapshot({ ...snapshot, error: err });
				return { ok: false as const, error: err };
			}
			const saved = sanitizePersonalProfile(data.profile);
			// Bump generation on commit so GETs started mid-flight during this write cannot overwrite it.
			writeGeneration += 1;
			setSnapshot(
				{
					loaded: true,
					profile: saved,
					tutorContextActive: data.tutorContextActive === true,
					error: null,
				},
				true,
			);
			return { ok: true as const, profile: saved };
		} catch {
			const err = "Could not reach the server to save your learning profile.";
			setSnapshot({ ...snapshot, error: err });
			return { ok: false as const, error: err };
		} finally {
			pendingWrites = Math.max(0, pendingWrites - 1);
		}
	});
	writeQueue = task.then(() => undefined, () => undefined);
	return task;
}

export async function skipPersonalProfileClient(): Promise<
	{ ok: true; profile: PersonalLearningProfile } | { ok: false; error: string }
> {
	pendingWrites += 1;
	writeGeneration += 1;
	const task = writeQueue.then(async () => {
		try {
			const res = await fetch("/api/learner/profile", {
				method: "PATCH",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ onboardingSkipped: true }),
			});
			const data = (await res.json().catch(() => ({}))) as {
				profile?: unknown;
				tutorContextActive?: boolean;
				error?: string;
			};
			if (!res.ok) {
				const err = data.error ?? "Could not skip learning profile right now.";
				setSnapshot({ ...snapshot, error: err });
				return { ok: false as const, error: err };
			}
			const saved = sanitizePersonalProfile(data.profile);
			writeGeneration += 1;
			setSnapshot(
				{
					loaded: true,
					profile: saved,
					tutorContextActive: data.tutorContextActive === true,
					error: null,
				},
				true,
			);
			return { ok: true as const, profile: saved };
		} catch {
			const err = "Could not reach the server to update your learning profile.";
			setSnapshot({ ...snapshot, error: err });
			return { ok: false as const, error: err };
		} finally {
			pendingWrites = Math.max(0, pendingWrites - 1);
		}
	});
	writeQueue = task.then(() => undefined, () => undefined);
	return task;
}

export async function clearPersonalProfileClient(
	section: PersonalProfileSection,
): Promise<{ ok: true; profile: PersonalLearningProfile; deleted: boolean } | { ok: false; error: string }> {
	pendingWrites += 1;
	writeGeneration += 1;
	const task = writeQueue.then(async () => {
		try {
			const query = section === "all" ? "" : `?section=${encodeURIComponent(section)}`;
			const res = await fetch(`/api/learner/profile${query}`, { method: "DELETE" });
			const data = (await res.json().catch(() => ({}))) as {
				profile?: unknown;
				deleted?: boolean;
				tutorContextActive?: boolean;
				error?: string;
			};
			if (!res.ok) {
				const err = data.error ?? "Could not delete learning profile data.";
				setSnapshot({ ...snapshot, error: err });
				return { ok: false as const, error: err };
			}
			const updated = sanitizePersonalProfile(data.profile);
			if (data.deleted === true || section === "all") {
				lastDeletedAllAtMs = Math.max(lastDeletedAllAtMs, Date.now(), timestampMs(snapshot.profile.updatedAt));
			}
			writeGeneration += 1;
			setSnapshot(
				{
					loaded: true,
					profile: updated,
					tutorContextActive: data.tutorContextActive === true,
					error: null,
				},
				true,
			);
			return { ok: true as const, profile: updated, deleted: data.deleted === true };
		} catch {
			const err = "Could not reach the server to delete your learning profile.";
			setSnapshot({ ...snapshot, error: err });
			return { ok: false as const, error: err };
		} finally {
			pendingWrites = Math.max(0, pendingWrites - 1);
		}
	});
	writeQueue = task.then(() => undefined, () => undefined);
	return task;
}

export function resetPersonalProfileStoreForTests(): void {
	snapshot = SERVER_SNAPSHOT;
	inFlightLoad = null;
	pendingWrites = 0;
	writeGeneration = 0;
	readSequence = 0;
	lastDeletedAllAtMs = 0;
	writeQueue = Promise.resolve();
	emitStore();
}

function subscribe(listener: () => void) {
	ensureWindowListener();
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

export function usePersonalProfile(initialProfile?: PersonalLearningProfile): PersonalProfileStoreSnapshot {
	const initialSnapshot = useMemo<PersonalProfileStoreSnapshot>(
		() =>
			initialProfile
				? {
						loaded: true,
						profile: sanitizePersonalProfile(initialProfile),
						tutorContextActive: false,
						error: null,
					}
				: SERVER_SNAPSHOT,
		[initialProfile],
	);

	const hub = useNotifyHub();
	useEffect(() => {
		if (!hub) return;
		const unsubscribe = hub.subscribe("daily-goal-changed", event => {
			if (event.targetChanged) void loadPersonalProfileClient(true);
		});
		const stopResync = hub.onResync(() => { void loadPersonalProfileClient(true); });
		return () => {
			unsubscribe();
			stopResync();
		};
	}, [hub]);

	const getServerSnapshot = useCallback(() => initialSnapshot, [initialSnapshot]);
	const snap = useSyncExternalStore(subscribe, () => snapshot, getServerSnapshot);

	useEffect(() => {
		if (initialProfile) {
			hydratePersonalProfile(initialProfile);
		} else if (!snapshot.loaded) {
			void loadPersonalProfileClient();
		}
	}, [initialProfile]);

	return !snap.loaded && initialProfile ? initialSnapshot : snap;
}
