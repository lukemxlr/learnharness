/**
 * M2 Activity Index & Insights Service Layer (Zone-4 server layer).
 *
 * Maintains incremental `activity-index.json`, integrates Flashcards review history read-only,
 * and projects the 7-weekday calendar heatmap + Two-Track Effort vs. Verified Mastery insights.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import type { ActivityIndex, ActivityInsightsPayload } from "../core/contracts/activity.ts";
import type { ChatRecord } from "../core/contracts/chat.ts";
import { emit } from "../core/events.ts";
import {
	applyChatToActivityIndex,
	projectActivityInsights,
	rebuildActivityIndex,
	recomputeAggregatesFromWatermarks,
	removeChatFromActivityIndex,
	toDateKey,
} from "../core/activity/index-model.ts";
import { effectiveSettings, stores } from "./stores.ts";

/** Fault-tolerant read-only reader of Flashcards review counts grouped by YYYY-MM-DD. */
function readFlashcardsReviewWatermark(dataDir: string = PATHS.data): ActivityIndex["flashcardsWatermark"] | undefined {
	const file = path.join(/* turbopackIgnore: true */ dataDir, "core-plugin-data", "flashcards", "flashcards.json");
	try {
		if (!fs.existsSync(/* turbopackIgnore: true */ file)) return undefined;
		const parsed = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ file, "utf8")) as {
			revision?: number;
			reviews?: Array<{ at?: number | string }>;
		};
		if (!parsed || !Array.isArray(parsed.reviews)) return undefined;
		const byDay: Record<string, number> = {};
		for (const rev of parsed.reviews) {
			if (!rev || (typeof rev.at !== "number" && typeof rev.at !== "string")) continue;
			const dateKey = toDateKey(rev.at);
			byDay[dateKey] = (byDay[dateKey] ?? 0) + 1;
		}
		return {
			revision: typeof parsed.revision === "number" ? parsed.revision : 0,
			reviewCount: parsed.reviews.length,
			byDay,
		};
	} catch {
		return undefined;
	}
}

function loadAllFullChats(): ChatRecord[] {
	return stores.chatStore
		.listChats()
		.map((summary) => stores.chatStore.getChat(summary.id))
		.filter((c): c is ChatRecord => c !== null);
}

export function rebuildActivityIndexNow(): ActivityIndex {
	const chats = loadAllFullChats();
	const examSims = stores.examSimStore.listFullSimulations();
	const flashcardsWatermark = readFlashcardsReviewWatermark();
	const rebuilt = rebuildActivityIndex({ chats, examSims, flashcardsWatermark });
	stores.activityIndexStore.writeIndex(rebuilt);
	emit("activity-index-changed", {});
	return rebuilt;
}

export function getOrBuildActivityIndex(): ActivityIndex {
	const existing = stores.activityIndexStore.readIndex();
	if (!existing) return rebuildActivityIndexNow();

	// Lightly sync flashcards review count if its revision moved
	const fcWm = readFlashcardsReviewWatermark();
	if (fcWm && existing.flashcardsWatermark?.revision !== fcWm.revision) {
		const updated = recomputeAggregatesFromWatermarks({ ...existing, flashcardsWatermark: fcWm });
		stores.activityIndexStore.writeIndex(updated);
		return updated;
	}
	return existing;
}

/** O(1) incremental update called right after a turn settles or a chat updates. */
export function updateActivityIndexForChat(chat: ChatRecord): ActivityIndex {
	const current = stores.activityIndexStore.readIndex();
	if (!current) return rebuildActivityIndexNow();
	const next = applyChatToActivityIndex(current, chat);
	stores.activityIndexStore.writeIndex(next);
	emit("activity-index-changed", {});
	return next;
}

/** Incremental removal when a session is deleted. */
export function removeChatFromActivityIndexNow(chatId: string): void {
	const current = stores.activityIndexStore.readIndex();
	if (!current) return;
	const next = removeChatFromActivityIndex(current, chatId);
	stores.activityIndexStore.writeIndex(next);
	emit("activity-index-changed", {});
}

export function getActivityInsights(options: {
	rangeDays?: number;
	subjectFilter?: string | null;
	now?: Date;
} = {}): ActivityInsightsPayload {
	const index = getOrBuildActivityIndex();
	const evidence = stores.learnerStore.readEvidence();
	const competencies = stores.learnerStore.listCompetencies();
	const settings = effectiveSettings().learner;
	return projectActivityInsights({
		index,
		evidence,
		competencies,
		settings,
		rangeDays: options.rangeDays ?? 84,
		subjectFilter: options.subjectFilter ?? null,
		now: options.now,
	});
}
