import { createHash } from "node:crypto";
import type { SourceExcerpt } from "../core/source-references.ts";

export function sha256Hex(bytes: Uint8Array | string): string {
	return createHash("sha256").update(bytes).digest("hex");
}

/** Build a deterministic receipt for an excerpt that was actually returned to the model. */
export function buildSourceExcerpt(
	input: Omit<SourceExcerpt, "version" | "id" | "readAt"> & { readAt?: string },
): SourceExcerpt {
	const textDigest = sha256Hex(input.text).slice(0, 24);
	const id = `src_${sha256Hex(JSON.stringify([
		1,
		input.sourceKind,
		input.sourceId,
		input.versionHash,
		input.unit,
		input.page ?? null,
		input.charStart,
		input.charEnd,
		textDigest,
	])).slice(0, 24)}`;
	return {
		version: 1,
		id,
		sourceKind: input.sourceKind,
		sourceId: input.sourceId,
		displayName: input.displayName,
		...(input.mimeType ? { mimeType: input.mimeType } : {}),
		versionHash: input.versionHash,
		unit: input.unit,
		...(input.page !== undefined ? { page: input.page } : {}),
		charStart: input.charStart,
		charEnd: input.charEnd,
		text: input.text,
		...(input.visual ? { visual: true } : {}),
		readAt: input.readAt ?? new Date().toISOString(),
	};
}
