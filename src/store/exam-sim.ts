/**
 * ExamSimStore — one atomic JSON file per Mock Exam Simulation under PATHS.examsSim (M5).
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import type { MockExamSimulation, MockExamSimulationSummary } from "../core/contracts/exam-sim.ts";
import { taskHasUnresolvedGoodNotesPages } from "../core/exams-sim/scoring.ts";
import type { ExamSimStore } from "../core/ports.ts";
import { removeLeftoverTemps, writeFileAtomicSync } from "./atomic-write.ts";

const SAFE_ID_RE = /^[A-Za-z0-9_-]+$/;

function simFile(dir: string, id: string): string {
	if (!SAFE_ID_RE.test(id)) throw new Error(`Invalid exam simulation id: ${id}`);
	return path.join(/* turbopackIgnore: true */ dir, `${id}.json`);
}

function effectiveNeedsReviewCount(sim: MockExamSimulation): number {
	if (!sim.grading) return 0;
	let count = 0;
	for (const task of sim.tasks) {
		const r = sim.grading.taskResults.find((tr) => tr.taskId === task.id);
		if (!r) continue;
		if (r.needsReview || (typeof r.overridePoints !== "number" && taskHasUnresolvedGoodNotesPages(sim, task.id))) {
			count++;
		}
	}
	return count;
}

function toSummary(sim: MockExamSimulation): MockExamSimulationSummary {
	return {
		id: sim.id,
		title: sim.title,
		subject: sim.subject,
		...(sim.goalId ? { goalId: sim.goalId } : {}),
		status: sim.status,
		taskCount: sim.tasks.length,
		totalPoints: sim.tasks.reduce((sum, t) => sum + (t.maxPoints || 0), 0),
		durationMinutes: sim.durationMinutes,
		scoreRatio: sim.grading ? sim.grading.provisionalRatio : null,
		needsReviewCount: effectiveNeedsReviewCount(sim),
		committedToMemory: Boolean(sim.grading?.committedToMemoryAt),
		createdAt: sim.createdAt,
		updatedAt: sim.updatedAt,
		...(sim.submittedAt ? { submittedAt: sim.submittedAt } : {}),
	};
}

export function createExamSimStore(dir: string = PATHS.examsSim): ExamSimStore {
	const getSimulation = (id: string): MockExamSimulation | null => {
		if (!SAFE_ID_RE.test(id)) return null;
		try {
			const parsed = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ simFile(dir, id), "utf8")) as unknown;
			if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
			return parsed as MockExamSimulation;
		} catch {
			return null;
		}
	};

	const listFullSimulations = (): MockExamSimulation[] => {
		try {
			fs.mkdirSync(/* turbopackIgnore: true */ dir, { recursive: true });
			return fs
				.readdirSync(/* turbopackIgnore: true */ dir)
				.filter((f) => f.endsWith(".json") && !f.includes(".tmp-"))
				.map((f) => getSimulation(f.slice(0, -5)))
				.filter((s): s is MockExamSimulation => s !== null)
				.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
		} catch {
			return [];
		}
	};

	const listSimulations = (): MockExamSimulationSummary[] => listFullSimulations().map(toSummary);

	const saveSimulation = (sim: MockExamSimulation): MockExamSimulation => {
		fs.mkdirSync(/* turbopackIgnore: true */ dir, { recursive: true });
		writeFileAtomicSync(simFile(dir, sim.id), `${JSON.stringify(sim, null, "\t")}\n`, {
			allowInPlaceFallback: true,
		});
		return sim;
	};

	const deleteSimulation = (id: string): boolean => {
		if (!SAFE_ID_RE.test(id)) return false;
		const file = simFile(dir, id);
		try {
			fs.unlinkSync(/* turbopackIgnore: true */ file);
			removeLeftoverTemps(file);
			return true;
		} catch {
			return false;
		}
	};

	return { listSimulations, listFullSimulations, getSimulation, saveSimulation, deleteSimulation };
}

let examSimSerialQueue: Promise<unknown> = Promise.resolve();

/** Serialize async read-modify-write pipelines against ExamSimStore. */
export function enqueueExamSimWork<T>(fn: () => Promise<T> | T): Promise<T> {
	const next = examSimSerialQueue.then(fn, fn);
	examSimSerialQueue = next.catch(() => {});
	return next;
}

export const examSimStore: ExamSimStore = createExamSimStore();
