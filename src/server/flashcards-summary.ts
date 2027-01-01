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

export interface FlashcardCatalogCard {
	recall?: { question: string; rating: number; at: string }[];
	id: string;
	question: string;
	answer: string;
	deckNames: string[];
}

export interface FlashcardCatalog {
	readable: boolean;
	cards: FlashcardCatalogCard[];
}

/**
 * Read-only catalog of existing flashcards for D01 goal links. A missing file or
 * any skipped/unreadable proposition is reported as not fully readable so callers
 * never prune links based on a transient/corrupt read.
 */
export function readFlashcardCatalog(dataDir: string = PATHS.data): FlashcardCatalog {
	const file = path.join(/* turbopackIgnore: true */ dataDir, "core-plugin-data", "flashcards", "flashcards.json");
	if (!fs.existsSync(/* turbopackIgnore: true */ file)) return { readable: false, cards: [] };
	try {
		const raw = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ file, "utf8")) as {
			version?: number;
			propositions?: Record<string, unknown>;
			decks?: Array<{ id?: unknown; name?: unknown; propositionIds?: unknown }>;
		};
		if (!raw || raw.version !== 1 || !raw.propositions || typeof raw.propositions !== "object" || Array.isArray(raw.propositions)) {
			return { readable: false, cards: [] };
		}
		const decks = Array.isArray(raw.decks) ? raw.decks : [];
		const cards: FlashcardCatalogCard[] = [];
		let complete = true;
		for (const [key, value] of Object.entries(raw.propositions)) {
			if (!value || typeof value !== "object" || Array.isArray(value)) {
				complete = false;
				continue;
			}
			const proposition = value as Record<string, unknown>;
			if (proposition.archived === true) continue;
			const id = typeof proposition.id === "string" && proposition.id.trim() ? proposition.id.trim() : key;
			const rawCues = Array.isArray(proposition.cues) ? proposition.cues : [];
			const cue = rawCues.find(
				(item) =>
					item &&
					typeof item === "object" &&
					!Array.isArray(item) &&
					(item as Record<string, unknown>).deleted !== true &&
					typeof (item as Record<string, unknown>).question === "string" &&
					typeof (item as Record<string, unknown>).answer === "string",
			) as Record<string, unknown> | undefined;
			const question =
				(typeof cue?.question === "string" && cue.question.trim()) ||
				(typeof proposition.question === "string" && proposition.question.trim()) ||
				(typeof proposition.name === "string" && proposition.name.trim()) ||
				id;
			const answer =
				(typeof cue?.answer === "string" && cue.answer.trim()) ||
				(typeof proposition.answer === "string" && proposition.answer.trim()) ||
				(typeof proposition.statement === "string" && proposition.statement.trim()) ||
				"";
			const deckNames = [
				...new Set(
					decks
						.filter((deck) => Array.isArray(deck.propositionIds) && deck.propositionIds.includes(id) && typeof deck.name === "string")
						.map((deck) => (deck.name as string).trim())
						.filter(Boolean),
				),
			];
			const recall = rawCues.flatMap(cue => {
				if (!cue || cue.deleted || typeof cue.question !== "string" ||
					![1, 2, 3, 4].includes(cue.latestRating) || !Number.isFinite(cue.lastReviewedAt) ||
					Math.abs(cue.lastReviewedAt) > 8.64e15) return [];
				return [{ question: cue.question, rating: cue.latestRating, at: new Date(cue.lastReviewedAt).toISOString() }];
			});
			cards.push({ id, question, answer, deckNames, ...(recall.length ? { recall } : {}) });
		}
		cards.sort((a, b) => a.question.localeCompare(b.question) || a.id.localeCompare(b.id));
		return { readable: complete, cards };
	} catch {
		return { readable: false, cards: [] };
	}
}

export function readFlashcardsDueSummary(
	dataDir: string = PATHS.data,
	nowMs: number = Date.now(),
	includeDueIds = false,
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
		const solutionsByCard = new Map<string,string[]>();
		for (const card of ready) {
			for (const cue of reviewCues(card, {})) {
				if (!cue.solutionFor) continue;
				solutionIds.add(cue.solutionFor);
				if (includeDueIds) solutionsByCard.set(card.id,[...solutionsByCard.get(card.id) ?? [],cue.solutionFor]);
			}
		}
		return { available: true, enabled, totalCards: total.size, dueNow: due.size, overdueCount, decks,
			...(includeDueIds ? {dueIds:[...due],solutionsByCard:Object.fromEntries(solutionsByCard)} : {}),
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
