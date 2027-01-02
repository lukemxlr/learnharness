import {
	errorPatternDecisionId,
	normalizeCauseKey,
	type ErrorPatternDecision,
} from "../core/learner/patterns-strategies.ts";
import { getAppDb, withAppTransaction } from "../store/sqlite/db.ts";
import {
	errorPatternInput,
	putErrorPatternDecision,
	readErrorPatternDecisions,
} from "../store/sqlite/error-patterns.ts";

export function listErrorPatternDecisions(): ErrorPatternDecision[] {
	return readErrorPatternDecisions(getAppDb());
}

export function saveErrorPatternDecision(raw: unknown): ErrorPatternDecision {
	const parsed = errorPatternInput.safeParse(raw);
	if (!parsed.success) {
		throw new Error("Check pattern label, status, and note.");
	}
	const causeKey = normalizeCauseKey(parsed.data.causeKey);
	if (!causeKey) {
		throw new Error("Pattern cause key is required.");
	}
	const id = errorPatternDecisionId(causeKey);
	const note = parsed.data.note?.trim() || undefined;
	const decision: ErrorPatternDecision = {
		id,
		causeKey,
		status: parsed.data.status,
		label: parsed.data.label.trim(),
		...(note ? { note } : {}),
		updatedAt: new Date().toISOString(),
	};
	return withAppTransaction((db) => putErrorPatternDecision(db, decision));
}
