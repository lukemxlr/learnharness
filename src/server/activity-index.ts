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
import type { MockExamSimulation } from "../core/contracts/exam-sim.ts";
import { emitAppDbEvent } from "../store/sqlite/db.ts";
import {
	ACTIVITY_CALCULATION_VERSION,
	applyChatToActivityIndex,
	applyExamSimToActivityIndex,
	projectActivityInsights,
	rebuildActivityIndex,
	recomputeAggregatesFromWatermarks,
	removeChatFromActivityIndex,
	removeExamSimFromActivityIndex,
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
			reviews?: Array<{ at?: number | string; propositionId?: string }>;
			propositions?: Record<string, { source?: { subject?: string } }>;
		};
		if (!parsed || !Array.isArray(parsed.reviews)) return undefined;
		const byDay: Record<string, number> = {};
		const days = new Map<string, Map<string, { subject: string; hour: number; count: number }>>();
		for (const rev of parsed.reviews) {
			if (!rev || (typeof rev.at !== "number" && typeof rev.at !== "string")) continue;
			const date = new Date(rev.at);
			if (!Number.isFinite(date.getTime())) continue;
			const dateKey = toDateKey(date);
			const label = rev.propositionId ? parsed.propositions?.[rev.propositionId]?.source?.subject : undefined;
			const subject = (typeof label === "string" && label.trim()) || "Flashcards";
			const hour = date.getHours();
			const groups = days.get(dateKey) ?? new Map();
			days.set(dateKey, groups);
			const key = JSON.stringify([subject.toLowerCase(), hour]);
			const group = groups.get(key) ?? { subject, hour, count: 0 };
			group.count++;
			groups.set(key, group);
			byDay[dateKey] = (byDay[dateKey] ?? 0) + 1;
		}
		return {
			revision: typeof parsed.revision === "number" ? parsed.revision : 0,
			reviewCount: parsed.reviews.length,
			groups: Object.fromEntries([...days].map(([day, groups]) => [day, [...groups.values()]])),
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
	emitAppDbEvent("activity-index-changed", {});
	return rebuilt;
}

export function getOrBuildActivityIndex(): ActivityIndex {
	const existing = stores.activityIndexStore.readIndex();
	if (existing?.calculationVersion !== ACTIVITY_CALCULATION_VERSION) return rebuildActivityIndexNow();

	// A restored store may reuse a revision or have no cards at all.
	const fcWm = readFlashcardsReviewWatermark();
	if (JSON.stringify(existing.flashcardsWatermark) !== JSON.stringify(fcWm)) {
		const updated = recomputeAggregatesFromWatermarks({ ...existing, flashcardsWatermark: fcWm });
		stores.activityIndexStore.writeIndex(updated);
		return updated;
	}
	return existing;
}

/** O(1) incremental update called right after a turn settles or a chat updates. */
export function updateActivityIndexForChat(chat: ChatRecord): ActivityIndex {
	const current = stores.activityIndexStore.readIndex();
	if (current?.calculationVersion !== ACTIVITY_CALCULATION_VERSION) return rebuildActivityIndexNow();
	const next = applyChatToActivityIndex(current, chat);
	stores.activityIndexStore.writeIndex(next);
	emitAppDbEvent("activity-index-changed", {});
	return next;
}

/** Incremental removal when a session is deleted. */
export function removeChatFromActivityIndexNow(chatId: string): void {
	const current = stores.activityIndexStore.readIndex();
	if (!current) return;
	if (current.calculationVersion !== ACTIVITY_CALCULATION_VERSION) return void rebuildActivityIndexNow();
	const next = removeChatFromActivityIndex(current, chatId);
	stores.activityIndexStore.writeIndex(next);
	emitAppDbEvent("activity-index-changed", {});
}

/** Incremental update when a mock exam simulation is saved, submitted, or graded. */
export function updateActivityIndexForExamSim(sim: MockExamSimulation): ActivityIndex {
	const current = stores.activityIndexStore.readIndex();
	if (current?.calculationVersion !== ACTIVITY_CALCULATION_VERSION) return rebuildActivityIndexNow();
	const next = applyExamSimToActivityIndex(current, sim);
	stores.activityIndexStore.writeIndex(next);
	emitAppDbEvent("activity-index-changed", {});
	return next;
}

/** Incremental removal when a practice exam simulation is deleted. */
export function removeExamSimFromActivityIndexNow(simId: string): void {
	const current = stores.activityIndexStore.readIndex();
	if (!current) return;
	if (current.calculationVersion !== ACTIVITY_CALCULATION_VERSION) return void rebuildActivityIndexNow();
	const next = removeExamSimFromActivityIndex(current, simId);
	stores.activityIndexStore.writeIndex(next);
	emitAppDbEvent("activity-index-changed", {});
}

export function getActivityInsights(options: {
	rangeDays?: number;
	subjectFilter?: string | null;
	now?: Date;
} = {}): ActivityInsightsPayload {
	const index = getOrBuildActivityIndex();
	const evidence = stores.learnerStore.readEvidence();
	const competencies = stores.learnerStore.listCompetencies();
	const watchpoints = stores.learnerStore.listWatchpoints();
	const settings = effectiveSettings().learner;
	const payload = projectActivityInsights({
		index,
		evidence,
		competencies,
		watchpoints,
		settings,
		rangeDays: options.rangeDays ?? 84,
		subjectFilter: options.subjectFilter ?? null,
		now: options.now,
	});
	const sessionTitles: Record<string, string> = {};
	for (const chat of stores.chatStore.listChats()) {
		sessionTitles[chat.id] = chat.title;
	}
	const examSimTitles: Record<string, string> = {};
	for (const sim of stores.examSimStore.listSimulations()) {
		examSimTitles[sim.id] = sim.title;
	}
	return {
		...payload,
		sessionTitles,
		examSimTitles,
	};
}
