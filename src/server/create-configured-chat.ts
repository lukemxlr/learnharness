import {
	defaultPractice, isValidLibraryEntryId, needsMaterial, normalizeSessionLibraryAccess, parsePracticeConfig,
	syncGoalLibraryAccess, type ChatRecord, type GoalLibrarySyncMeta, type SessionLearningContext,
	type SessionLibraryAccess,
} from "../core/index.ts";
import { readSettings as readSettingsRecord } from "../store/settings.ts";
import { createChat, titleFromPrompt } from "./chats.ts";
import { expandSessionLibraryAccessToMaterialSources, reconcileLibraryCatalog } from "./library.ts";
import { stores } from "./stores.ts";

export class SessionOptionsError extends Error {
	readonly status = 400;
}

export function hasActiveMistakeSource(learningContext?: SessionLearningContext): boolean {
	return !learningContext?.memoryDisabled && stores.learnerStore.listWatchpoints().some(w => w.status === "active");
}

export function resolveChatLibraryAccess(chat: Pick<ChatRecord, "learningContext" | "settings">): {
	libraryAccess: SessionLibraryAccess | undefined;
	goalLibrarySync: GoalLibrarySyncMeta | undefined;
	hasMaterials: boolean;
} {
	const goal = chat.learningContext?.goalId ? stores.goalsStore.getGoal(chat.learningContext.goalId) : null;
	const synced = goal
		? syncGoalLibraryAccess(
			chat.settings?.libraryAccess,
			chat.settings?.goalLibrarySync,
			goal.libraryRefs?.map(ref => ref.id) ?? [],
		)
		: null;
	const libraryAccess = synced ? synced.libraryAccess : chat.settings?.libraryAccess;
	const goalLibrarySync = synced ? synced.goalLibrarySync : chat.settings?.goalLibrarySync;
	const normalized = normalizeSessionLibraryAccess(libraryAccess);
	const hasMaterials =
		!!normalized &&
		(normalized.mode === "all" || (normalized.mode === "selected" && normalized.allowedIds.length > 0)) &&
		expandSessionLibraryAccessToMaterialSources(normalized, undefined, reconcileLibraryCatalog(undefined, false)).length > 0;
	return { libraryAccess, goalLibrarySync, hasMaterials };
}

function normalizeGoalLibrarySync(raw: GoalLibrarySyncMeta | undefined): GoalLibrarySyncMeta | undefined {
	if (!raw || typeof raw !== "object" || !Array.isArray(raw.syncedIds)) return undefined;
	const syncedIds = Array.from(new Set(raw.syncedIds.filter(id => isValidLibraryEntryId(id))));
	const ambiguousIds = Array.isArray(raw.ambiguousIds)
		? Array.from(new Set(raw.ambiguousIds.filter(id => isValidLibraryEntryId(id))))
		: [];
	return {
		syncedIds,
		...(raw.userRestricted ? { userRestricted: true } : {}),
		...(ambiguousIds.length > 0 ? { ambiguousIds } : {}),
	};
}

export function createConfiguredChat(title: string, kind: "practice" | undefined,
	learningContext: SessionLearningContext | undefined, rawPractice: unknown, rawAccess: unknown,
	rawGoalLibrarySync?: GoalLibrarySyncMeta) {
	const libraryAccess = normalizeSessionLibraryAccess(rawAccess);
	const goalLibrarySync = normalizeGoalLibrarySync(rawGoalLibrarySync);
	const preferences = readSettingsRecord();
	let practice;
	if (kind && (rawPractice !== undefined || !learningContext?.sessionIntent || learningContext.sessionIntent === "practice")) {
		try {
			practice = parsePracticeConfig(rawPractice === undefined ? preferences?.general?.practiceDefaults ?? defaultPractice : rawPractice);
		} catch (error) {
			throw new SessionOptionsError((error as Error).message);
		}
		if (needsMaterial(practice) && (!libraryAccess || !expandSessionLibraryAccessToMaterialSources(libraryAccess).length)) {
			throw new SessionOptionsError("Select available library materials or change your practice options.");
		}
		if (practice.source === "Repeat mistakes" && !hasActiveMistakeSource(learningContext)) {
			throw new SessionOptionsError("No active mistakes available. Choose another source.");
		}
	}
	const chat = createChat(titleFromPrompt(title || "Untitled session"), kind, learningContext, true);
	// Stamp the strong model at creation. Subsequent picks belong to the session.
	const strong = preferences?.models?.strong;
	if (strong?.model || libraryAccess || goalLibrarySync || practice) {
		stores.chatStore.saveSettings(chat.id, {
			...(practice ? { practice } : {}),
			...(strong?.model ? { model: { provider: strong.model.provider, id: strong.model.id }, thinkingLevel: strong.thinkingLevel } : {}),
			...(libraryAccess ? { libraryAccess } : {}),
			...(goalLibrarySync ? { goalLibrarySync } : {}),
		});
	}
	return chat;
}
