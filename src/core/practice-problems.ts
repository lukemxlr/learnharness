/** The native common practice pose fields, shared unchanged by plugin poses. */
import { formats, levels, sources } from "./practice-config.ts";
import { Type } from "typebox";

export const practiceProblemInputSchema = Type.Object({
	difficulty: Type.Optional(Type.String({ enum: [...levels] })),
	format: Type.Optional(Type.String({ enum: [...formats] })),
	source: Type.Optional(Type.String({ enum: [...sources] })),
	choices: Type.Optional(Type.Array(Type.String(), { minItems: 2, maxItems: 20 })),
	statement: Type.String({
		description:
			"REQUIRED — the problem as the learner sees it (markdown + LaTeX). Must be self-contained and " +
			"solvable from the session's material. NEVER announces the target proposition.",
	}),
	mode: Type.Union([Type.Literal("recall"), Type.Literal("discrimination"), Type.Literal("composition")], {
		description: "REQUIRED — the demand mode: recall, discrimination, or composition (bare words, no quotes).",
	}),
	target: Type.Optional(
		Type.Array(Type.String(), {
			minItems: 1,
			description:
				"The id(s) this problem exercises, in ONE of two separate namespaces: a competency [id] from the " +
				"learner-memory context, or a proposition id from the session context's [id] list — never mix them up " +
				"or substitute one for the other. Include when the problem clearly exercises a known target; OMIT " +
				"entirely when it does not. Names are normalized to ids at the seam; an unknown or ambiguous id is rejected.",
		}),
	),
	modelSolution: Type.String({
		description: "REQUIRED — the full solution, moves in order, committed BEFORE the learner sees the problem. This IS the reveal — conclude shows it verbatim; never re-author it.",
	}),
	replacesProblemCallId: Type.Optional(
		Type.String({
			minLength: 1,
			description:
				"OPTIONAL (worksheet adaptive replacement only) — the toolCallId of an untouched, open worksheet problem to replace in Adaptive mode. Never pass an ID of a problem the learner has started or submitted.",
		}),
	),
});
