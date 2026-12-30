/**
 * THE PRACTICE TOOLS (practice sessions, owner design 2026-10-04): the
 * practice agent's ENTIRE toolset — `problem` (pose: terminates the turn;
 * the commitment rides the call's arguments, hidden from the learner UI)
 * and `conclude` (end the problem: normal result, the turn continues so
 * the same reply can reveal + pose the next). The gating law (owner
 * ruling): an agent cannot pose while a problem is active and cannot
 * conclude with nothing active — activeProblemOf is the single fold both
 * gates read.
 *
 * Mechanics-only descriptions (the doctrine ruling, 2026-10-04): the tool
 * descriptions carry WHAT to pass and WHAT happens — the theory, the
 * commit-before-pose law, the hint ladder all live in the system prompt
 * (prompts/practice/10-doctrine.md).
 */

import { Type, type Static } from "typebox";
import { formats, levels, type PracticeConfig } from "../../core/practice-config.ts";
import { practiceProgress, sessionPractice } from "../../core/practice-progress.ts";
import { practiceProblemInputSchema } from "../../core/practice-problems.ts";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { resolveTargetId } from "../../core/chains.ts";
import { stripModelValueDebris } from "../../core/value-debris.ts";
import { readTool } from "./read.ts";
import { lsTool } from "./ls.ts";
import { findTool } from "./find.ts";
import { grepTool } from "./grep.ts";
import { jobTools, type JobToolContext } from "./jobs.ts";
import { proberGraphTools, type GraphToolContext } from "./graph.ts";
import { activeProblemOf, openProblemsOf, pendingRetest } from "../../core/native-messages.ts";
import { MAX_WORKSHEET_OPEN } from "../../core/input-events.ts";
import type { LhMessage } from "../../core/native-messages.ts";
import { concludeResult, invalidInputResult, problemResult } from "../tool-execute.ts";
import { healEncodedArguments, healToolRecord } from "./heal.ts";


/** The two SEPARATE target namespaces a pose may name (A02, M1): learner-memory
 *  competency ids and knowledge-graph proposition ids. Neither is ever resolved
 *  through the other — no name/title equating across namespaces. A token that
 *  resolves in both to DIFFERENT ids is ambiguous and rejected. */
export interface PracticeTargetContext {
	/** The WHOLE-graph node list, read fresh per pose (owner round 9 — the
	 *  mastery-trace contract): targets validate against every proposition,
	 *  not just the session's picks, so pickless sessions and future
	 *  graph-tools poses stay valid. Absent (tests) = that namespace unchecked. */
	graphNodes?: () => ReadonlyArray<Pick<import("../../core/contracts/graph.ts").GraphNode, "id" | "name">>;
	/** Active learner-memory competencies (id + title), read fresh per pose:
	 *  competency targets validate and normalize here — also with an empty or
	 *  disabled graph. Absent (tests) = that namespace unchecked. */
	competencies?: () => ReadonlyArray<Pick<import("../../core/contracts/learner.ts").CompetencyRecord, "id" | "title">>;
}

/** Resolve ONE target string inside the COMPETENCY namespace: exact id first,
 *  then a UNIQUE case-insensitive title match (titles are model-facing handles,
 *  like proposition names). Null = unknown or ambiguous (duplicate titles). */
export function resolveCompetencyTargetId(
	target: string,
	competencies: ReadonlyArray<Pick<import("../../core/contracts/learner.ts").CompetencyRecord, "id" | "title">>,
): string | null {
	const t = stripModelValueDebris(target);
	if (t.length === 0) return null;
	if (competencies.some((c) => c.id === t)) return t;
	const lower = t.toLowerCase();
	const byTitle = competencies.filter((c) => stripModelValueDebris(c.title).toLowerCase() === lower);
	return byTitle.length === 1 ? byTitle[0]!.id : null;
}

/** Normalize pose target tokens into canonical ids, per namespace (the seam both
 *  native and plugin poses share): a token resolving in exactly one namespace
 *  becomes that namespace's id; a cross-namespace collision or an unknown token
 *  passes through raw for execute to reject. */
export function normalizeProblemTargets(
	targets: readonly string[],
	ctx: PracticeTargetContext | undefined,
): string[] {
	if (!ctx?.graphNodes && !ctx?.competencies) return [...targets];
	const nodes = ctx.graphNodes?.() ?? [];
	const comps = ctx.competencies?.() ?? [];
	return targets.map((t) => {
		if (typeof t !== "string") return t;
		const compId = ctx.competencies ? resolveCompetencyTargetId(t, comps) : null;
		const graphId = ctx.graphNodes ? resolveTargetId(t, nodes) : null;
		if (compId && graphId && compId !== graphId) return t;
		return compId ?? graphId ?? t;
	});
}

/** The record-reading context the gates need (the plan-tools idiom). */
export interface PracticeToolContext {
	chatId: string;
	chatStore: { getChat(id: string): { messages: LhMessage[]; kind?: string; settings?: { practice?: PracticeConfig } } | null };
	/** See PracticeTargetContext: graph propositions + active competencies, each
	 *  validated read-fresh per pose. Absent (tests) = no validation. */
	graphNodes?: PracticeTargetContext["graphNodes"];
	competencies?: PracticeTargetContext["competencies"];
	/** THE RARELY-NEEDED SET (owner round 10, 2026-10-05): the map readers
	 *  behind the SAME settings gate as the prober's (graphToolsEnabled at
	 *  the composition root); the research + pdf jobs (both keyless).
	 *  Each absent context (tests) = absent from the registry. */
	graph?: GraphToolContext;
	jobs?: JobToolContext;
}

/** TURN-SCOPED GATE STATE (the BKT incident, 2026-10-05): the gates used
 *  to read the STORED record — but the record freezes at the turn's
 *  write-ahead (persistTurn lands only at turn END), so a mid-turn
 *  conclude → pose pair could never see each other: every conclude
 *  succeeded against the stale record and every following pose died on
 *  "a problem is already active" until the model gave up ("the problem
 *  slot is stuck"). The gate seeds ONCE from the record at construction
 *  (one practiceTools per turn — chat-handler builds the agent per
 *  request, so there is no cross-turn leakage), and the executes flip
 *  this closure — the intra-turn truth the record cannot hold yet. */
export interface PracticeGate {
	problemActive: boolean;
	openProblems?: Set<string>;
	submittedProblems?: ReadonlySet<string>;
	concludedProblems?: Set<string>;
	protectedProblems?: Set<string>;
	maxOpenProblems?: number;
	populatingWorksheet?: boolean;
	allowAdaptiveReplace?: boolean;
	config?: PracticeConfig;
	progress?: ReturnType<typeof practiceProgress>;
	supportOnly?: boolean;
	awaitingNext?: boolean;
	retest?: ReturnType<typeof pendingRetest>;
}

function gateState(gate: PracticeGate) {
	if (!gate.openProblems) gate.openProblems = gate.problemActive ? new Set(["__active__"]) : new Set();
	if (!gate.concludedProblems) gate.concludedProblems = new Set();
	if (!gate.protectedProblems) gate.protectedProblems = new Set();
	const maxOpenProblems = gate.maxOpenProblems ?? 1;
	return {
		openProblems: gate.openProblems,
		concludedProblems: gate.concludedProblems,
		protectedProblems: gate.protectedProblems,
		maxOpenProblems,
	};
}

/** Seed the turn's gate from the record (result-aware openProblemsOf —
 *  only cleanly-posed problems count). */
export function createPracticeGate(ctx: PracticeToolContext): PracticeGate {
	const record = ctx.chatStore.getChat(ctx.chatId);
	const last = record?.messages.at(-1);
	const config = record ? sessionPractice(record.messages, record.settings?.practice) : undefined;
	// Only the answer observer resolves unambiguous native and matching plugin submissions.
	const submittedProblems = new Set<string>();
	const progress = record ? practiceProgress(record.messages, record.settings?.practice, undefined, (id, _message, event) => {
		if (event === "answer") submittedProblems.add(id);
	}) : undefined;
	const openList = record ? openProblemsOf(record.messages) : [];
	const openProblems = new Set(openList.map(entry => entry.toolCallId));
	const concludedProblems = new Set(progress?.concludedProblemIds ?? []);
	const protectedProblems = new Set(progress?.protectedProblemIds ?? []);
	const lastAction = last?.role === "custom" && last.customType === "practice-action"
		? (last.details as { type?: string; count?: number } | undefined)
		: undefined;
	const explicitPopulate = lastAction?.type === "worksheet-populate";
	const initialWorksheetStart = Boolean(
		progress &&
		progress.viewMode === "worksheet" &&
		openProblems.size === 0 &&
		progress.completed === 0 &&
		progress.items.length === 0,
	);
	const populatingWorksheet = explicitPopulate || initialWorksheetStart;
	const remainingGoal = progress ? Math.max(1, progress.goal - progress.completed) : 1;
	const requestedPopulateCount = explicitPopulate && typeof lastAction?.count === "number" && Number.isSafeInteger(lastAction.count) && lastAction.count > 0
		? Math.min(MAX_WORKSHEET_OPEN, lastAction.count)
		: MAX_WORKSHEET_OPEN;
	const maxOpenProblems = populatingWorksheet
		? Math.min(MAX_WORKSHEET_OPEN, remainingGoal, openProblems.size + requestedPopulateCount)
		: Math.max(1, openProblems.size);
	const supportOnly = Boolean(progress?.help || progress?.anyHelp || progress?.interimPending || progress?.interimRetry);
	return {
		config,
		progress,
		supportOnly,
		problemActive: openProblems.size > 0,
		openProblems,
		submittedProblems,
		concludedProblems,
		protectedProblems,
		maxOpenProblems,
		populatingWorksheet,
		allowAdaptiveReplace: Boolean(progress && progress.difficulty === "Adaptive" && !supportOnly && !populatingWorksheet && !openList.some(entry => entry.pluginProblem)),
		...(record && last?.role === "custom" && last.customType === "practice-next" ? { retest: pendingRetest(record.messages) } : {}),
	};
}

// ─── problem: the pose ───────────────────────────────────────────────────────

export const problemInputObject = practiceProblemInputSchema;

export type ProblemInput = Static<typeof problemInputObject>;

export function problemTool(
	gate: PracticeGate,
	targets?: PracticeTargetContext,
): AgentTool<typeof problemInputObject> {
	return {
		name: "problem",
		label: "problem",
		description:
			"Pose one practice problem. Ends the turn — the learner works in the thinking field; their thinking " +
			"traces and answer commits arrive back as labeled messages. The modelSolution rides this call's " +
			"arguments and stays hidden from the learner until you conclude (conclude shows it verbatim — the " +
			"reveal needs no new field). Only one problem may be active — conclude it before posing the next.",
		parameters: problemInputObject,
		executionMode: "sequential",
		prepareArguments: (args: unknown) => {
			const healed = healEncodedArguments(args, problemInputObject);
			// TARGET NORMALIZATION (owner round 9): names silently become ids —
			// the RECORD carries canonical ids (the mastery trace groups on
			// them); unresolvable strings pass through for execute to reject.
			// UNTAGGED PROBLEMS (owner round 12): an explicit empty list is
			// the model saying "no targets" — healed AWAY, so the record's
			// canonical form is tagged-or-absent, never [].
			if (!targets?.graphNodes && !targets?.competencies) {
				const bare = (healed as { target?: unknown }).target;
				return Array.isArray(bare) && bare.length === 0
					? ({ ...(healed as Record<string, unknown>), target: undefined } as never)
					: (healed as never);
			}
			const target = (healed as { target?: unknown }).target;
			if (!Array.isArray(target) || target.length === 0) {
				return { ...(healed as Record<string, unknown>), target: undefined } as never;
			}
			const normalized = normalizeProblemTargets(target.map(String), targets);
			if (normalized.every((t, i) => t === target[i])) return healed as never;
			return { ...(healed as Record<string, unknown>), target: normalized } as never;
		},
		execute: async (toolCallId, input) => {
			const retestTarget = gate.retest?.target;
			const refused = admitPracticeProblem(gate, input, targets, "problem", toolCallId);
			if (refused) return refused;
			const { openProblems, maxOpenProblems } = gateState(gate);
			const terminate = !input.replacesProblemCallId && (!gate.populatingWorksheet || openProblems.size >= maxOpenProblems);
			const base = problemResult(terminate);
			const details: Record<string, unknown> = {};
			if (retestTarget) details.retestTarget = retestTarget;
			if (input.replacesProblemCallId) details.replacesProblemCallId = input.replacesProblemCallId;
			return Object.keys(details).length ? { ...base, details } : base;
		},
	};
}

/** One synchronous admission for native AND plugin poses; no await can split the gate.
 *  A target token is admissible when it resolves in exactly one namespace (or to
 *  the same id in both); unknown or cross-namespace-ambiguous tokens are rejected
 *  so the record never carries a target the evidence pass cannot attribute. */
export function admitPracticeProblem(
	gate: PracticeGate,
	input: { target?: string[]; statement?: string; difficulty?: string; format?: string; source?: string; choices?: string[]; replacesProblemCallId?: string },
	targets?: PracticeTargetContext,
	toolName = "problem",
	toolCallId?: string,
) {
	const { openProblems, concludedProblems, protectedProblems, maxOpenProblems } = gateState(gate);
	if (toolName !== "problem" && (gate.populatingWorksheet || openProblems.size > 0)) {
		return invalidInputResult(toolName, ["Plugin problems require a separate single-problem turn."]);
	}
	const replacesId = typeof input.replacesProblemCallId === "string" && input.replacesProblemCallId.trim()
		? input.replacesProblemCallId.trim()
		: undefined;
	if (replacesId) {
		if (!openProblems.has(replacesId) || concludedProblems.has(replacesId)) {
			return invalidInputResult(toolName, [`Cannot replace ${replacesId}: it is not an open worksheet problem.`]);
		}
		if (protectedProblems.has(replacesId)) {
			return invalidInputResult(toolName, ["Cannot adaptively replace a problem the learner has already started."]);
		}
		if (!gate.allowAdaptiveReplace) {
			return invalidInputResult(toolName, ["Adaptive replacement of remaining problems is only allowed in Adaptive difficulty mode."]);
		}
	} else {
		if (openProblems.size >= maxOpenProblems) {
			return invalidInputResult(toolName, ["a problem is already active — call conclude on it before posing the next one"]);
		}
		if (gate.awaitingNext) return invalidInputResult(toolName, ["Wait for the learner to request the next problem."]);
	}
	if (gate.progress?.replace && input.statement?.trim() === gate.progress.replace.trim())
		return invalidInputResult(toolName, ["Replace the unclear problem with a different example."]);
	if (gate.config && gate.progress) {
		const { level, format } = gate.progress;
		if (level && input.difficulty !== level)
			return invalidInputResult(toolName, ["Set difficulty to " + level + " and match the problem to that level."]);
		if (!levels.some(l => l === input.difficulty))
			return invalidInputResult(toolName, ["Invalid difficulty."]);
		if (gate.progress.source !== "Mixed" && input.source !== gate.progress.source)
			return invalidInputResult(toolName, ["Use source: " + gate.progress.source]);
		if (gate.progress.formats.length > 0 && (gate.populatingWorksheet || replacesId)) {
			if (!input.format || !gate.progress.formats.includes(input.format as (typeof formats)[number]))
				return invalidInputResult(toolName, ["Use format: " + gate.progress.formats.join(", ")]);
		} else if ((format && !gate.populatingWorksheet && !replacesId && input.format !== format) || (input.format && !formats.some(f => f === input.format)))
			return invalidInputResult(toolName, ["Use format: " + (format ?? formats.join(", "))]);
		if (toolName !== "problem" && input.format?.endsWith("choice"))
			return invalidInputResult(toolName, ["Use the native problem tool for choice formats."]);
		if (input.format?.endsWith("choice") && (!input.choices || input.choices.length < 2 ||
			input.choices.some(c => !c.trim()) || new Set(input.choices.map(c => c.trim())).size !== input.choices.length))
			return invalidInputResult(toolName, ["Provide distinct choices."]);
	}
	if ((targets?.graphNodes || targets?.competencies) && input.target?.length) {
		const nodes = targets.graphNodes?.() ?? [];
		const comps = targets.competencies?.() ?? [];
		const unknown = input.target.filter((target) => {
			const compId = targets.competencies ? resolveCompetencyTargetId(target, comps) : null;
			const graphId = targets.graphNodes ? resolveTargetId(target, nodes) : null;
			if (compId && graphId && compId !== graphId) return true;
			return !compId && !graphId;
		});
		if (unknown.length) return invalidInputResult(toolName, [`target ${JSON.stringify(unknown)} is not a known competency or proposition — targets must be a competency id from the learner-memory context or a proposition id from the session context (the namespaces are separate); if neither is known, omit target entirely`]);
	}
	if (gate.retest && !replacesId) {
		const expected = normalizeProblemTargets(gate.retest.target, targets).sort();
		const actual = normalizeProblemTargets(input.target ?? [], targets).sort();
		if (input.statement?.trim() === gate.retest.statement || JSON.stringify(expected) !== JSON.stringify(actual)) {
			return invalidInputResult(toolName, ["Pose a different task on the same retest target."]);
		}
		delete gate.retest;
	}
	if (replacesId) {
		openProblems.delete(replacesId);
	}
	openProblems.add(toolCallId ?? `pose_${openProblems.size + 1}`);
	gate.problemActive = openProblems.size > 0;
	return undefined;
}

// ─── conclude: the end of a problem ──────────────────────────────────────────

export const concludeInputObject = Type.Object({
	problemCallId: Type.Optional(
		Type.String({
			minLength: 1,
			description: "REQUIRED when multiple worksheet problems are open — the exact toolCallId of the open problem being concluded. Optional when only one problem is active.",
		}),
	),
	correctedFromMessageId: Type.Optional(Type.String({
		description: "Only when a later submission solves a previously incorrect answer to this same problem, identify that earlier incorrect submission by its message ID from the practice brief. Never infer correction from help or a second submission alone.",
	})),
	outcome: Type.Union(
		[
			Type.Literal("solved"),
			Type.Literal("solvedWithHints"),
			Type.Literal("movedOn"),
			Type.Literal("surrendered"),
			Type.Literal("dismissed"),
		],
		{ description: "REQUIRED — the outcome: solved, solvedWithHints, movedOn, or surrendered — bare words, no quotes (dismissed is synthesized, never yours)." },
	),
	verdict: Type.String({
		description: "REQUIRED — the plain-language verdict: what was credited, where it broke. On a wrong answer: localize the break, do NOT give the correction.",
	}),
	rung: Type.Union(
		[Type.Literal("R0"), Type.Literal("R1"), Type.Literal("R2"), Type.Literal("R3"), Type.Literal("R4"), Type.Literal("R5"), Type.Null()],
		{ description: "REQUIRED — the hint-ladder rung the problem needed: R0 through R5, or null = no hint was given (bare, no quotes)." },
	),
	missClass: Type.Union(
		[
			Type.Literal("cue"),
			Type.Literal("discrimination"),
			Type.Literal("execution"),
			Type.Literal("careless"),
			Type.Literal("structural"),
			Type.Null(),
		],
		{ description: "REQUIRED — the miss classification: cue, discrimination, execution, careless, or structural — or null = no miss (bare, no quotes)." },
	),
	retest: Type.Boolean({ description: "REQUIRED — true marks the problem for a fresh-surface retest before the session ends." }),
});

export type ConcludeInput = Static<typeof concludeInputObject>;

export function concludeTool(gate: PracticeGate): AgentTool<typeof concludeInputObject> {
	return {
		name: "conclude",
		label: "conclude",
		description:
			"Conclude the active problem: records the outcome + verdict, reveals the committed solution, and frees " +
			"the learner's composer. After the result, say your closing words about the learner's work if useful, then " +
			"END YOUR TURN — no further tool calls. The next problem is NEVER posed here: it waits for the learner's " +
			"explicit go-ahead (a *Next problem* message, or their own words asking for the next one). Between problems, " +
			"answer their questions about the concluded one. Nothing may conclude unless a problem is active.",
		parameters: concludeInputObject,
		prepareArguments: (args: unknown) => healEncodedArguments(args, concludeInputObject) as never,
		executionMode: "sequential",
		execute: async (_toolCallId, input) => {
			if (gate.populatingWorksheet) return invalidInputResult("conclude", ["Keep existing problems open while loading the worksheet."]);
			if (gate.supportOnly) return invalidInputResult("conclude", ["Support only. Answer in text. Keep the original open."]);
			const { openProblems, concludedProblems } = gateState(gate);
			if (!gate.problemActive || openProblems.size === 0) {
				return invalidInputResult("conclude", ["no active problem to conclude — pose one first"]);
			}
			if (input.outcome === "dismissed") {
				return invalidInputResult("conclude", [
					'outcome "dismissed" is reserved for host-synthesized dismissals — use solved, solvedWithHints, movedOn, or surrendered',
				]);
			}
			const explicitId = typeof input.problemCallId === "string" && input.problemCallId.trim() ? input.problemCallId.trim() : undefined;
			if (!explicitId && openProblems.size > 1) {
				return invalidInputResult("conclude", ["multiple problems are open — pass the exact problemCallId to conclude"]);
			}
			const targetId = explicitId ?? [...openProblems][0]!;
			if (concludedProblems.has(targetId) || !openProblems.has(targetId)) {
				return invalidInputResult("conclude", [`problem ${targetId} is not open or was already concluded`]);
			}
			if (!(targetId === "__active__" && !gate.submittedProblems) && !gate.submittedProblems?.has(targetId)) {
				return invalidInputResult("conclude", [`Wait for the learner to submit an answer to problem ${targetId}.`]);
			}
			openProblems.delete(targetId);
			if (targetId !== "__active__") concludedProblems.add(targetId);
			gate.problemActive = openProblems.size > 0;
			// A new turn reads the updated count, type rotation and learner's level decision.
			gate.awaitingNext = !!gate.config && openProblems.size === 0;
			return targetId === "__active__" ? concludeResult() : concludeResult({ problemCallId: targetId });
		},
	};
}

/** The practice toolset (the practice agent's whole registry). */
export function practiceTools(ctx: PracticeToolContext, gate: PracticeGate = createPracticeGate(ctx)): Record<string, AgentTool<any>> {
	// ONE gate per turn, shared by native/plugin poses and conclude.
	// THE RARELY-NEEDED SET (owner round 10): read/ls/find/grep over the
	// learner's files (always — the same read-only set the teacher and
	// prober carry), the research + pdf jobs (available without search
	// keys; demo/visual stay teach-only), and
	// the prober's map readers when the settings gate opened. None are
	// toggle-filtered: problem/conclude are the session; these are
	// exceptions the doctrine says to reach for rarely.
	const jobs = ctx.jobs ? jobTools(ctx.jobs) : null;
	// healToolRecord (owner, 2026-10-09 — the whitehead generalization):
	// the standard argument heal over the WHOLE registry. problem/conclude
	// keep their own (target-normalizing) prepareArguments as the composed
	// inner pass; the double heal is idempotent by construction.
	return healToolRecord({
		problem: problemTool(gate, { graphNodes: ctx.graphNodes, competencies: ctx.competencies }),
		conclude: concludeTool(gate),
		read: readTool,
		ls: lsTool,
		find: findTool,
		grep: grepTool,
		...(jobs?.research ? { research: jobs.research } : {}),
		...(jobs ? { pdf: jobs.pdf! } : {}),
		...(ctx.graph ? proberGraphTools(ctx.graph) : {}),
	});
}
