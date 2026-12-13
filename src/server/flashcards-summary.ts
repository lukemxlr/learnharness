/**
 * Fault-Tolerant Read-Only Bridge for the Flashcards Core Plugin (FSRS-6 due semantics).
 *
 * Reads `<LH_DATA_DIR>/core-plugin-data/flashcards/flashcards.json` and `plugins-state.json`
 * strictly read-only. Never fails if Flashcards is disabled, empty, or corrupted.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import type { FlashcardsDueSummary } from "../core/contracts/activity.ts";

import { readPluginState } from "./plugin-host.ts";
import { graphStore, readGraphNodes } from "../store/graph.ts";
import { reviewSelection, liveIds, reviewCues } from "../../plugins/flashcards/src/selection.cjs";
import { studyDay } from "../../plugins/flashcards/src/scheduler.cjs";

interface Card {
	id: string;
	schedule: { state: number; dueDay?: string; due: number };
	cues: { id: string; solutionFor?: string; deleted?: boolean }[];
	learningCueId?: string;
}

export function readFlashcardsDueSummary(
	dataDir: string = PATHS.data,
	nowMs: number = Date.now(),
): FlashcardsDueSummary {
	let enabled = false;
	try {
		enabled = readPluginState(path.join(/* turbopackIgnore: true */ dataDir, "plugins-state.json")).enabled.flashcards === true;
	} catch { /* The host refuses invalid plugin state. */ }
	if (!enabled) {
		return { available: false, enabled: false, totalCards: 0, dueNow: 0, overdueCount: 0, decks: [] };
	}
	const file = path.join(/* turbopackIgnore: true */ dataDir, "core-plugin-data", "flashcards", "flashcards.json");
	if (!fs.existsSync(/* turbopackIgnore: true */ file)) {
		return { available: true, enabled: true, totalCards: 0, dueNow: 0, overdueCount: 0, decks: [] };
	}
	try {
		const raw = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ file, "utf8")) as {
			version: number;
			settings?: { dayStart?: number };
			propositions: Record<string, Card>;
			decks: { id: string; name: string; propositionIds: string[] }[];
		};
		if (!raw || raw.version !== 1 || !raw.propositions || typeof raw.propositions !== "object") {
			return { available: false, enabled: true, totalCards: 0, dueNow: 0, overdueCount: 0, decks: [] };
		}
		const nodes = dataDir === PATHS.data ? graphStore.readNodes()
			: readGraphNodes(path.join(/* turbopackIgnore: true */ dataDir, "graph", "nodes.jsonl"));
		const live = liveIds(raw, new Set(nodes.map(n => n.id)));
		const { candidates, ready } = reviewSelection(raw, live, nowMs) as { candidates: Card[]; ready: Card[] };
		const total = new Set(candidates.map(p => p.id));
		const due = new Set(ready.map(p => p.id));
		const today = studyDay(nowMs, raw.settings?.dayStart);
		const overdueCount = ready.filter(({ schedule }) => schedule.state === 2 && schedule.dueDay
			? schedule.dueDay < today : schedule.due < nowMs - 86_400_000).length;
		const decks = raw.decks.map(deck => {
			const ids = [...new Set(deck.propositionIds)].filter(id => total.has(id));
			return { id: deck.id, name: deck.name, total: ids.length, due: ids.filter(id => due.has(id)).length };
		});
		const solutionIds = new Set<string>();
		for (const card of ready) {
			for (const cue of reviewCues(card, {})) {
				if (cue.solutionFor) solutionIds.add(cue.solutionFor);
			}
		}
		return { available: true, enabled, totalCards: total.size, dueNow: due.size, overdueCount, decks,
			...(solutionIds.size ? { solutionCompetencyIds: [...solutionIds] } : {}) };
	} catch (err) {
		return {
			available: false,
			enabled: true,
			totalCards: 0,
			dueNow: 0,
			overdueCount: 0,
			decks: [],
			error: err instanceof Error ? err.message : "Could not read Flashcards store",
		};
	}
}
