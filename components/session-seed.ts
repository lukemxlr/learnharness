import type { DispatchJobStatus, LhMessage } from "@/src/core";

export interface SessionSeed {
	messages: LhMessage[];
	jobs: DispatchJobStatus[];
}

// Pass the JSON text through React Flight, not the native object graph. The
// client must start with the same values as a GET JSON read; Flight's object
// reviver and large-text encoding have different semantics.
export function serializeSessionSeed(seed: SessionSeed): string {
	return JSON.stringify(seed);
}

export function parseSessionSeed(json: string): SessionSeed {
	return JSON.parse(json) as SessionSeed;
}
