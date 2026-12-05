/**
 * GoalsStore — one atomic JSON file per Exam or Free Learning Goal under PATHS.goals (M3).
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import type { LearningGoal } from "../core/contracts/goals.ts";
import type { GoalsStore } from "../core/ports.ts";
import { removeLeftoverTemps, writeFileAtomicSync } from "./atomic-write.ts";

const SAFE_ID_RE = /^[A-Za-z0-9_-]+$/;

/** Byte-stable id comparison, matching SQLite's default BINARY `id ASC` collation. */
function compareIds(a: { id: string }, b: { id: string }): number {
	return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function goalFile(dir: string, id: string): string {
	if (!SAFE_ID_RE.test(id)) throw new Error(`Invalid goal id: ${id}`);
	return path.join(/* turbopackIgnore: true */ dir, `${id}.json`);
}

export function createGoalsStore(dir: string = PATHS.goals): GoalsStore {
	const getGoal = (id: string): LearningGoal | null => {
		if (!SAFE_ID_RE.test(id)) return null;
		try {
			const parsed = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ goalFile(dir, id), "utf8")) as unknown;
			if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
			return parsed as LearningGoal;
		} catch {
			return null;
		}
	};

	const listGoals = (): LearningGoal[] => {
		try {
			fs.mkdirSync(/* turbopackIgnore: true */ dir, { recursive: true });
			return fs
				.readdirSync(/* turbopackIgnore: true */ dir)
				.filter((f) => f.endsWith(".json") && !f.includes(".tmp-"))
				.map((f) => getGoal(f.slice(0, -5)))
				.filter((g): g is LearningGoal => g !== null)
				.sort((a, b) => {
					// Upcoming exams with dates first, then by updatedAt descending.
					// Ties (same examDate, same updatedAt, or both missing/empty
					// examDate) fall back to id ASC so the result never depends on
					// the filesystem's directory enumeration order. This mirrors the
					// SQLite adapter's ORDER BY exactly.
					if (a.examDate && b.examDate) {
						const byDate = a.examDate.localeCompare(b.examDate);
						return byDate !== 0 ? byDate : compareIds(a, b);
					}
					if (a.examDate && !b.examDate) return -1;
					if (!a.examDate && b.examDate) return 1;
					const byUpdatedAt = b.updatedAt.localeCompare(a.updatedAt);
					return byUpdatedAt !== 0 ? byUpdatedAt : compareIds(a, b);
				});
		} catch {
			return [];
		}
	};

	const saveGoal = (goal: LearningGoal): LearningGoal => {
		fs.mkdirSync(/* turbopackIgnore: true */ dir, { recursive: true });
		writeFileAtomicSync(goalFile(dir, goal.id), `${JSON.stringify(goal, null, "\t")}\n`, {
			allowInPlaceFallback: true,
		});
		return goal;
	};

	const deleteGoal = (id: string): boolean => {
		if (!SAFE_ID_RE.test(id)) return false;
		const file = goalFile(dir, id);
		try {
			fs.unlinkSync(/* turbopackIgnore: true */ file);
			removeLeftoverTemps(file);
			return true;
		} catch {
			return false;
		}
	};

	return { listGoals, getGoal, saveGoal, deleteGoal };
}

let goalsSerialQueue: Promise<unknown> = Promise.resolve();

/** Serialize async read-modify-write pipelines against GoalsStore. */
export function enqueueGoalWork<T>(fn: () => Promise<T> | T): Promise<T> {
	const next = goalsSerialQueue.then(fn, fn);
	goalsSerialQueue = next.catch(() => {});
	return next;
}

export const goalsStore: GoalsStore = createGoalsStore();
