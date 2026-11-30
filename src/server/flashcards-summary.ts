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

interface FlashcardSchedule {
	due?: number;
	dueDay?: string;
	state?: number;
}

interface FlashcardCue {
	id?: string;
	deleted?: boolean;
}

interface FlashcardProposition {
	id?: string;
	origin?: string;
	archived?: boolean;
	cues?: FlashcardCue[];
	schedule?: FlashcardSchedule;
}

interface FlashcardDeck {
	id?: string;
	name?: string;
	propositionIds?: string[];
}

interface FlashcardsStoreJson {
	version?: number;
	settings?: { dayStart?: number };
	decks?: FlashcardDeck[];
	propositions?: Record<string, FlashcardProposition>;
}

/** Replicates plugins/flashcards/src/scheduler.cjs studyDay + isDue cleanly in pure TS. */
function studyDay(nowMs: number, startHour = 4): string {
	const start = new Date(nowMs);
	start.setHours(startHour, 0, 0, 0);
	if (+start > nowMs) {
		start.setDate(start.getDate() - 1);
		start.setHours(startHour, 0, 0, 0);
	}
	return `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, "0")}-${String(start.getDate()).padStart(2, "0")}`;
}

function isScheduleDue(schedule: FlashcardSchedule | undefined, nowMs: number, dayStart = 4): { due: boolean; overdue: boolean } {
	if (!schedule) return { due: false, overdue: false };
	// Align with plugins/flashcards/src/backend.cjs: state === 0 are unlearned New cards, never due reviews.
	if (schedule.state === 0) return { due: false, overdue: false };
	const today = studyDay(nowMs, dayStart);
	if (schedule.state === 2 && typeof schedule.dueDay === "string") {
		return { due: today >= schedule.dueDay, overdue: today > schedule.dueDay };
	}
	if (typeof schedule.due === "number" && Number.isFinite(schedule.due)) {
		return { due: schedule.due <= nowMs, overdue: schedule.due < nowMs - 86_400_000 };
	}
	return { due: false, overdue: false };
}

function isFlashcardsPluginEnabled(dataDir: string): boolean {
	const stateFile = path.join(/* turbopackIgnore: true */ dataDir, "plugins-state.json");
	try {
		if (!fs.existsSync(/* turbopackIgnore: true */ stateFile)) return true; // core plugin enabled by default
		const parsed = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ stateFile, "utf8")) as {
			enabled?: Record<string, boolean>;
			plugins?: Record<string, { enabled?: boolean }>;
		};
		if (parsed?.enabled && typeof parsed.enabled.flashcards === "boolean") {
			return parsed.enabled.flashcards;
		}
		if (parsed?.plugins?.flashcards && typeof parsed.plugins.flashcards.enabled === "boolean") {
			return parsed.plugins.flashcards.enabled;
		}
		return true;
	} catch {
		return true;
	}
}

function readLiveGraphNodeIds(dataDir: string): Set<string> | null {
	const nodesFile = path.join(/* turbopackIgnore: true */ dataDir, "graph", "nodes.jsonl");
	if (!fs.existsSync(/* turbopackIgnore: true */ nodesFile)) return null;
	try {
		const raw = fs.readFileSync(/* turbopackIgnore: true */ nodesFile, "utf8");
		const ids = new Set<string>();
		for (const line of raw.split(/\r?\n/)) {
			const trimmed = line.trim();
			if (!trimmed) continue;
			try {
				const parsed = JSON.parse(trimmed) as { id?: unknown; archived?: unknown };
				if (typeof parsed.id === "string" && parsed.archived !== true) {
					ids.add(parsed.id);
				}
			} catch {
				/* ignore malformed line */
			}
		}
		return ids;
	} catch {
		return null;
	}
}

export function readFlashcardsDueSummary(
	dataDir: string = PATHS.data,
	nowMs: number = Date.now(),
): FlashcardsDueSummary {
	const enabled = isFlashcardsPluginEnabled(dataDir);
	if (!enabled) {
		return { available: false, enabled: false, totalCards: 0, dueNow: 0, overdueCount: 0, decks: [] };
	}
	const file = path.join(/* turbopackIgnore: true */ dataDir, "core-plugin-data", "flashcards", "flashcards.json");
	if (!fs.existsSync(/* turbopackIgnore: true */ file)) {
		return { available: true, enabled: true, totalCards: 0, dueNow: 0, overdueCount: 0, decks: [] };
	}
	try {
		const raw = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ file, "utf8")) as FlashcardsStoreJson;
		if (!raw || raw.version !== 1 || !raw.propositions || typeof raw.propositions !== "object") {
			return { available: false, enabled: true, totalCards: 0, dueNow: 0, overdueCount: 0, decks: [] };
		}
		const dayStart =
			typeof raw.settings?.dayStart === "number" && Number.isInteger(raw.settings.dayStart)
				? Math.max(0, Math.min(23, raw.settings.dayStart))
				: 4;
		const liveGraphNodeIds = readLiveGraphNodeIds(dataDir);

		let totalCards = 0;
		let dueNow = 0;
		let overdueCount = 0;

		const propDue = new Map<string, boolean>();
		for (const [id, prop] of Object.entries(raw.propositions)) {
			if (!prop || typeof prop !== "object" || prop.archived === true) continue;
			// Graph-origin cards whose underlying graph node was deleted/archived must not inflate due counts
			const isLocalOrigin = prop.origin === "file" || prop.origin === "manual";
			if (!isLocalOrigin && liveGraphNodeIds !== null && !liveGraphNodeIds.has(id)) continue;
			const activeCues = Array.isArray(prop.cues) ? prop.cues.filter((c) => c && !c.deleted) : [];
			if (activeCues.length === 0) continue;
			totalCards++;
			const status = isScheduleDue(prop.schedule, nowMs, dayStart);
			propDue.set(id, status.due);
			if (status.due) dueNow++;
			if (status.overdue) overdueCount++;
		}

		const decks = (Array.isArray(raw.decks) ? raw.decks : [])
			.filter((d): d is FlashcardDeck => Boolean(d && typeof d.id === "string"))
			.map((deck) => {
				const ids = Array.isArray(deck.propositionIds) ? deck.propositionIds : [];
				let deckTotal = 0;
				let deckDue = 0;
				for (const pid of ids) {
					if (!propDue.has(pid)) continue;
					deckTotal++;
					if (propDue.get(pid)) deckDue++;
				}
				return {
					id: deck.id!,
					name: String(deck.name || "Untitled deck"),
					due: deckDue,
					total: deckTotal,
				};
			});

		return { available: true, enabled: true, totalCards, dueNow, overdueCount, decks };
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
