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
