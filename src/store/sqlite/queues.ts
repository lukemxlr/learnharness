const QUEUES_REGISTRY_KEY = "__lhSerialWorkQueues_v1";

function getQueueMap(): Map<string, Promise<void>> {
	const g = globalThis as Record<string, unknown>;
	let map = g[QUEUES_REGISTRY_KEY] as Map<string, Promise<void>> | undefined;
	if (!map) {
		map = new Map<string, Promise<void>>();
		g[QUEUES_REGISTRY_KEY] = map;
	}
	return map;
}

/**
 * Serialize async/sync work items strictly in FIFO order per named queue, backed
 * by `globalThis` so multiple Next.js/bundler module instances share one lock.
 * A failed job rejects only its own caller and never poisons subsequent jobs.
 */
export function enqueueNamedSerialWork<T>(name: string, fn: () => Promise<T> | T): Promise<T> {
	const map = getQueueMap();
	const prev = map.get(name) ?? Promise.resolve();
	const next = prev.then(() => fn());
	const tail = next.then(
		() => undefined,
		() => undefined,
	);
	map.set(name, tail);
	return next;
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
	return enqueueNamedSerialWork("backup", () =>
		enqueueNamedSerialWork("library", () =>
			enqueueNamedSerialWork("goals", () =>
				enqueueNamedSerialWork("learner", () =>
					enqueueNamedSerialWork("exam-sim", () => enqueueNamedSerialWork("activity", fn)),
				),
			),
		),
	);
}
