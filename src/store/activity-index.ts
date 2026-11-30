/**
 * ActivityIndexStore — atomic JSON adapter for the rebuildable Activity Index (M2).
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { ACTIVITY_INDEX_FILE } from "../../config.ts";
import type { ActivityIndex } from "../core/contracts/activity.ts";
import type { ActivityIndexStore } from "../core/ports.ts";
import { removeLeftoverTemps, writeFileAtomicSync } from "./atomic-write.ts";

export function createActivityIndexStore(file: string = ACTIVITY_INDEX_FILE): ActivityIndexStore {
	const readIndex = (): ActivityIndex | null => {
		try {
			const parsed = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ file, "utf8")) as Partial<ActivityIndex> | null;
			if (!parsed || parsed.version !== 1 || !parsed.days || !parsed.sessionWatermarks) return null;
			return parsed as ActivityIndex;
		} catch {
			return null;
		}
	};

	const writeIndex = (index: ActivityIndex): void => {
		fs.mkdirSync(/* turbopackIgnore: true */ path.dirname(file), { recursive: true });
		writeFileAtomicSync(file, `${JSON.stringify(index)}\n`, { allowInPlaceFallback: true });
	};

	const clearIndex = (): void => {
		try {
			fs.unlinkSync(/* turbopackIgnore: true */ file);
			removeLeftoverTemps(file);
		} catch {
			/* ignore absent file */
		}
	};

	return { readIndex, writeIndex, clearIndex };
}

let activitySerialQueue: Promise<unknown> = Promise.resolve();

/** Serialize async read-modify-write pipelines against ActivityIndexStore. */
export function enqueueActivityWork<T>(fn: () => Promise<T> | T): Promise<T> {
	const next = activitySerialQueue.then(fn, fn);
	activitySerialQueue = next.catch(() => {});
	return next;
}

export const activityIndexStore: ActivityIndexStore = createActivityIndexStore();
