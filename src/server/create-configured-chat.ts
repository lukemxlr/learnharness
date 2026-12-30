import { defaultPractice, needsMaterial, parsePracticeConfig, normalizeSessionLibraryAccess, type SessionLearningContext } from "../core/index.ts";
import { readSettings as readSettingsRecord } from "../store/settings.ts";
import { createChat, titleFromPrompt } from "./chats.ts";
import { expandSessionLibraryAccessToMaterialSources } from "./library.ts";
import { stores } from "./stores.ts";

export class SessionOptionsError extends Error {
	readonly status = 400;
}

export function createConfiguredChat(title: string, kind: "practice" | undefined,
	learningContext: SessionLearningContext | undefined, rawPractice: unknown, rawAccess: unknown) {
	const libraryAccess = normalizeSessionLibraryAccess(rawAccess);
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
		if (practice.source === "Repeat mistakes" && (learningContext?.memoryDisabled || !stores.learnerStore.listWatchpoints().some(w => w.status === "active"))) {
			throw new SessionOptionsError("No active mistakes available. Choose another source.");
		}
	}
	const chat = createChat(titleFromPrompt(title || "Untitled session"), kind, learningContext, true);
	// Stamp the strong model at creation. Subsequent picks belong to the session.
	const strong = preferences?.models?.strong;
	if (strong?.model || libraryAccess || practice) {
		stores.chatStore.saveSettings(chat.id, {
			...(practice ? { practice } : {}),
			...(strong?.model ? { model: { provider: strong.model.provider, id: strong.model.id }, thinkingLevel: strong.thinkingLevel } : {}),
			...(libraryAccess ? { libraryAccess } : {}),
		});
	}
	return chat;
}
