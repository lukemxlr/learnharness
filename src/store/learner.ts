/**
 * LearnerStore — atomic JSON + append-only JSONL adapter under PATHS.learner (M1).
 *
 * Implements core/ports.ts LearnerStore. Uses synchronous atomic read-modify-write
 * (`writeFileAtomicSync`) plus an exported serial async queue (`enqueueLearnerWork`)
 * for multi-step async mutations (e.g., Memory Curator / AI re-evaluation).
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import type {
	CompetencyRecord,
	CuratorRunState,
	EvidenceAdjustment,
	EvidenceEntry,
	LearnerObservation,
	Watchpoint,
} from "../core/contracts/learner.ts";
import type { LearnerStore } from "../core/ports.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";

function filesIn(dir: string) {
	return {
		competencies: path.join(/* turbopackIgnore: true */ dir, "competencies.json"),
		evidence: path.join(/* turbopackIgnore: true */ dir, "evidence.jsonl"),
		watchpoints: path.join(/* turbopackIgnore: true */ dir, "watchpoints.json"),
		observations: path.join(/* turbopackIgnore: true */ dir, "observations.json"),
		curatorState: path.join(/* turbopackIgnore: true */ dir, "curator-state.json"),
	};
}

function readJsonArray<T>(file: string): T[] {
	try {
		const raw = fs.readFileSync(/* turbopackIgnore: true */ file, "utf8");
		const parsed = JSON.parse(raw) as unknown;
		return Array.isArray(parsed) ? (parsed as T[]) : [];
	} catch {
		return [];
	}
}

function writeJsonAtomic(file: string, value: unknown): void {
	fs.mkdirSync(/* turbopackIgnore: true */ path.dirname(file), { recursive: true });
	writeFileAtomicSync(file, `${JSON.stringify(value, null, "\t")}\n`, { allowInPlaceFallback: true });
}

function readJsonl<T>(file: string): T[] {
	let raw: string;
	try {
		raw = fs.readFileSync(/* turbopackIgnore: true */ file, "utf8");
	} catch {
		return [];
	}
	const out: T[] = [];
	for (const line of raw.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed) continue;
		try {
			out.push(JSON.parse(trimmed) as T);
		} catch {
			/* skip corrupt trailing line rather than losing the whole ledger */
		}
	}
	return out;
}

function writeJsonlAtomic<T>(file: string, items: readonly T[]): void {
	fs.mkdirSync(/* turbopackIgnore: true */ path.dirname(file), { recursive: true });
	const body = items.length > 0 ? `${items.map((item) => JSON.stringify(item)).join("\n")}\n` : "";
	writeFileAtomicSync(file, body, { allowInPlaceFallback: true });
}

export function createLearnerStore(dir: string = PATHS.learner): LearnerStore {
	const files = filesIn(dir);

	const listCompetencies = (): CompetencyRecord[] => readJsonArray<CompetencyRecord>(files.competencies);

	const getCompetency = (id: string): CompetencyRecord | null =>
		listCompetencies().find((c) => c.id === id) ?? null;

	const saveCompetencies = (records: CompetencyRecord[]): void => {
		writeJsonAtomic(files.competencies, records);
	};

	const upsertCompetency = (record: CompetencyRecord): CompetencyRecord => {
		const all = listCompetencies();
		const idx = all.findIndex((c) => c.id === record.id);
		if (idx >= 0) all[idx] = record;
		else all.push(record);
		saveCompetencies(all);
		return record;
	};

	const readEvidence = (): EvidenceEntry[] => readJsonl<EvidenceEntry>(files.evidence);

	const getEvidence = (id: string): EvidenceEntry | null =>
		readEvidence().find((e) => e.id === id) ?? null;

	const appendEvidence = (entry: EvidenceEntry): { entry: EvidenceEntry; created: boolean } => {
		const all = readEvidence();
		const existing = all.find((e) => e.dedupeKey === entry.dedupeKey);
		if (existing) return { entry: existing, created: false };
		all.push(entry);
		writeJsonlAtomic(files.evidence, all);
		return { entry, created: true };
	};

	const appendEvidenceBatch = (entries: readonly EvidenceEntry[]): { created: EvidenceEntry[]; total: number } => {
		if (entries.length === 0) return { created: [], total: 0 };
		const all = readEvidence();
		const seen = new Set(all.map((e) => e.dedupeKey));
		const created: EvidenceEntry[] = [];
		for (const entry of entries) {
			if (seen.has(entry.dedupeKey)) continue;
			seen.add(entry.dedupeKey);
			all.push(entry);
			created.push(entry);
		}
		if (created.length > 0) writeJsonlAtomic(files.evidence, all);
		return { created, total: all.length };
	};

	const saveEvidenceAll = (entries: readonly EvidenceEntry[]): void => {
		writeJsonlAtomic(files.evidence, entries);
	};

	const appendEvidenceAdjustment = (
		evidenceId: string,
		adjustment: EvidenceAdjustment,
	): EvidenceEntry | null => {
		const all = readEvidence();
		const idx = all.findIndex((e) => e.id === evidenceId);
		if (idx < 0) return null;
		const current = all[idx]!;
		// Immutable audit rule: `original` is NEVER mutated; only `adjustments[]` grows.
		const updated: EvidenceEntry = {
			...current,
			original: current.original,
			adjustments: [...current.adjustments, adjustment],
		};
		all[idx] = updated;
		writeJsonlAtomic(files.evidence, all);
		return updated;
	};

	const listWatchpoints = (): Watchpoint[] => readJsonArray<Watchpoint>(files.watchpoints);

	const saveWatchpoints = (watchpoints: Watchpoint[]): void => {
		writeJsonAtomic(files.watchpoints, watchpoints);
	};

	const listObservations = (): LearnerObservation[] => readJsonArray<LearnerObservation>(files.observations);

	const saveObservations = (observations: LearnerObservation[]): void => {
		writeJsonAtomic(files.observations, observations);
	};

	const readCuratorState = (): CuratorRunState => {
		try {
			const raw = fs.readFileSync(/* turbopackIgnore: true */ files.curatorState, "utf8");
			const parsed = JSON.parse(raw) as unknown;
			return parsed && typeof parsed === "object" && !Array.isArray(parsed)
				? (parsed as CuratorRunState)
				: {};
		} catch {
			return {};
		}
	};

	const writeCuratorState = (state: CuratorRunState): void => {
		writeJsonAtomic(files.curatorState, state);
	};

	return {
		listCompetencies,
		getCompetency,
		upsertCompetency,
		saveCompetencies,
		readEvidence,
		getEvidence,
		appendEvidence,
		appendEvidenceBatch,
		saveEvidenceAll,
		appendEvidenceAdjustment,
		listWatchpoints,
		saveWatchpoints,
		listObservations,
		saveObservations,
		readCuratorState,
		writeCuratorState,
	};
}

let learnerSerialQueue: Promise<unknown> = Promise.resolve();

/** Serialize async read-modify-write pipelines (e.g. curator diff commits, merges) against LearnerStore. */
export function enqueueLearnerWork<T>(fn: () => Promise<T> | T): Promise<T> {
	const next = learnerSerialQueue.then(fn, fn);
	learnerSerialQueue = next.catch(() => {});
	return next;
}

export const learnerStore: LearnerStore = createLearnerStore();
