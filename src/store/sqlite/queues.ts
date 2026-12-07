import { AsyncLocalStorage } from "node:async_hooks";
import {
	assertProfileAdmitsBackupQueueWork,
	assertProfileAdmitsRootQueueWork,
	decrementActiveLocalWork,
	incrementActiveLocalWork,
	isInsideAdmittedLocalWork,
	runWithAdmittedLocalWork,
	runWithAnyAdmittedLocalWork,
} from "./profile-lock.ts";

const QUEUES_REGISTRY_KEY = "__lhSerialWorkQueues_v1";
const RESTORE_DRAIN_CONTEXT_KEY = "__lhRestoreDrainContext_v1";

function getQueueMap(): Map<string, Promise<void>> {
	const g = globalThis as Record<string, unknown>;
	let map = g[QUEUES_REGISTRY_KEY] as Map<string, Promise<void>> | undefined;
	if (!map) {
		map = new Map<string, Promise<void>>();
		g[QUEUES_REGISTRY_KEY] = map;
	}
	return map;
}

function getRestoreDrainContext(): AsyncLocalStorage<boolean> {
	const g = globalThis as Record<string, unknown>;
	let als = g[RESTORE_DRAIN_CONTEXT_KEY] as AsyncLocalStorage<boolean> | undefined;
	if (!als) {
		als = new AsyncLocalStorage<boolean>();
		g[RESTORE_DRAIN_CONTEXT_KEY] = als;
	}
	return als;
}

/**
 * Serialize async/sync work items strictly in FIFO order per named queue, backed
 * by `globalThis` so multiple Next.js/bundler module instances share one lock.
 * A failed job rejects only its own caller and never poisons subsequent jobs.
 *
 * Root Class-B operations are checked synchronously against the profile maintenance
 * admission gate before enqueuing; once admitted, nested queue continuations (such as
 * `commitExamSimulationToMemory`'s `learner -> exam-sim` cascade) inherit admission via
 * `AsyncLocalStorage` so they drain deadlock-free during both `maintenancePhase === "draining"`
 * and graceful process shutdown.
 */
export function enqueueNamedSerialWork<T>(name: string, fn: () => Promise<T> | T, dataDir?: string): Promise<T> {
	const isRestoreDrain = getRestoreDrainContext().getStore() === true;
	const isAlreadyAdmitted = isRestoreDrain || isInsideAdmittedLocalWork(dataDir);
	if (!isAlreadyAdmitted) {
		try {
			if (name === "backup") {
				assertProfileAdmitsBackupQueueWork(dataDir);
			} else {
				assertProfileAdmitsRootQueueWork(dataDir);
			}
		} catch (err) {
			return Promise.reject(err);
		}
	}
	const trackActive = !isRestoreDrain;
	if (trackActive) {
		incrementActiveLocalWork();
	}
	const map = getQueueMap();
	const prev = map.get(name) ?? Promise.resolve();
	const next = prev.then(() =>
		isRestoreDrain ? fn() : runWithAdmittedLocalWork(dataDir, fn),
	);
	const tracked = trackActive
		? next.finally(() => {
				decrementActiveLocalWork();
			})
		: next;
	const tail = tracked.then(
		() => undefined,
		() => undefined,
	);
	map.set(name, tail);
	return tracked;
}

/**
 * Canonical lock acquisition order across all profile serial queues to prevent deadlocks
 * (notably `commitExamSimulationToMemory`, which nests `learner` -> `exam-sim`).
 */
export const PROFILE_WORK_QUEUE_ORDER = [
	"backup",
	"library",
	"goals",
	"learner",
	"exam-sim",
	"activity",
] as const;

/**
 * Execute `fn` inside all 6 profile work queues in the canonical deadlock-free order:
 * `backup -> library -> goals -> learner -> exam-sim -> activity`.
 */
export function withAllProfileWorkQueues<T>(fn: () => Promise<T> | T): Promise<T> {
	return getRestoreDrainContext().run(true, () =>
		runWithAnyAdmittedLocalWork(() =>
			PROFILE_WORK_QUEUE_ORDER.reduceRight<() => Promise<T>>(
				(next, queueName) => () => enqueueNamedSerialWork(queueName, next),
				() => Promise.resolve().then(fn),
			)(),
		),
	);
}

const PROFILE_STORE_QUEUE_ORDER = ["library", "goals", "learner", "exam-sim", "activity"] as const;

/**
 * Hold the outermost `"backup"` queue across an entire restore lifecycle (`draining -> exclusive -> reloading -> idle`),
 * while acquiring and releasing the 5 inner store queues (`library -> goals -> learner -> exam-sim -> activity`)
 * strictly around the exclusive swap phase so post-commit plugin reload never deadlocks on store queues AND
 * queued backup operations (such as `DELETE /api/backups/[id]`) wait until `reloading` returns to `idle`.
 */
export function withRestoreBackupQueueLifecycle<T>(
	fn: (withStoreQueues: <R>(inner: () => Promise<R> | R) => Promise<R>) => Promise<T>,
): Promise<T> {
	return getRestoreDrainContext().run(true, () =>
		runWithAnyAdmittedLocalWork(() =>
			enqueueNamedSerialWork("backup", () =>
				fn(<R>(inner: () => Promise<R> | R): Promise<R> =>
					PROFILE_STORE_QUEUE_ORDER.reduceRight<() => Promise<R>>(
						(next, queueName) => () => enqueueNamedSerialWork(queueName, next),
						() => Promise.resolve().then(inner),
					)(),
				),
			),
		),
	);
}
