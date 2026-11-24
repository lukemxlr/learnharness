/**
 * M5 Rubric-Based Practice Exam Grader & Clarifier Subagent (Zone-2 agent layer).
 *
 * Supports:
 * - Typed text answers
 * - GoodNotes annotated PDF pages rendered as PNG images (multimodal Vision input)
 * - Partial credit per rubric criterion
 * - Explicit acceptance of equivalent alternative valid approaches
 * - Mandatory `recognizedWork` excerpt when handwritten images are graded
 * - Honest `needsReview` flag + `uncertaintyReason` when handwriting is unclear or ambiguous
 */

import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { ImageContent, TextContent, UserMessage } from "@earendil-works/pi-ai";
import {
	recalculateExamGrading,
	type CriterionGradeResult,
	type ExamGradingResult,
	type ExamTask,
	type ExamTaskGradeResult,
	type MissClass,
	type MockExamSimulation,
} from "../../core/index.ts";
import { healEncodedArguments } from "../../core/argument-heal.ts";
import type { PiEngine } from "../models.ts";
import { invalidInputResult, toToolResult } from "../tool-execute.ts";
import { runSubagent } from "./pi-run.ts";

export interface GraderPageAttachment {
	page: number;
	taskIds: string[];
	pngBase64?: string;
	mimeType?: string;
	textExcerpt?: string;
}

const CriterionResultSchema = Type.Object({
	criterionId: Type.String(),
	awardedPoints: Type.Number({ minimum: 0, maximum: 100 }),
	status: Type.Union([
		Type.Literal("full"),
		Type.Literal("partial"),
		Type.Literal("missing"),
		Type.Literal("alternative_accepted"),
	]),
	feedback: Type.String({ minLength: 2 }),
});

const TaskGradeSchema = Type.Object({
	taskId: Type.String(),
	awardedPoints: Type.Number({ minimum: 0, maximum: 100 }),
	errorSplit: Type.Object({
		conceptual: Type.Number({ minimum: 0, maximum: 100 }),
		execution: Type.Number({ minimum: 0, maximum: 100 }),
		careless: Type.Number({ minimum: 0, maximum: 100 }),
		omitted: Type.Number({ minimum: 0, maximum: 100 }),
	}),
	recognizedWork: Type.Optional(Type.String()),
	needsReview: Type.Boolean(),
	uncertaintyReason: Type.Optional(Type.String()),
	missClass: Type.Optional(
		Type.Union([
			Type.Literal("cue"),
			Type.Literal("discrimination"),
			Type.Literal("execution"),
			Type.Literal("careless"),
			Type.Literal("structural"),
			Type.Null(),
		]),
	),
	criteria: Type.Array(CriterionResultSchema),
	summaryFeedback: Type.String({ minLength: 4 }),
});

const ExamGradingSubmitSchema = Type.Object({
	overallFeedback: Type.String({ minLength: 4 }),
	taskResults: Type.Array(TaskGradeSchema, { minItems: 1 }),
});

const ClarifyTaskSubmitSchema = Type.Object({
	taskResult: TaskGradeSchema,
});

const GRADER_SYSTEM_PROMPT = `You are LearnHarness's Fair, Rubric-Based Practice Exam Grader.

Grading Principles:
1. Evaluate strictly criterion-by-criterion against each task's hiddenRubric. Award fair partial credit for correct intermediate steps even if a later arithmetic or sign slip occurs.
2. ACCEPT equivalent alternative valid methods! If the learner used a valid approach that differs from the modelSolution (e.g. a different theorem, graphical proof, or valid algebraic path), mark the criterion "alternative_accepted" and award full credit.
3. Distinguish error types cleanly in errorSplit (points lost per category):
   - conceptual: wrong underlying principle, formula, or reasoning
   - execution: right idea, procedural step error
   - careless: minor sign flip, arithmetic slip, or copying typo
   - omitted: blank or unanswered part
4. HANDWRITTEN / GOODNOTES PAGES:
   - Always fill "recognizedWork" with a concise verbatim transcription of the key steps/equations you read from the learner's handwritten pages for that task.
   - If handwriting is illegible, cut off, ambiguous, or page mapping is uncertain, set "needsReview": true and explain clearly in "uncertaintyReason" — NEVER guess silently or penalize unfairly without flagging!
5. Call submit_exam_grading once with complete results for every task.`;

function formatTaskPromptBlock(sim: MockExamSimulation, pagesByTask: Map<string, GraderPageAttachment[]>): string {
	return sim.tasks
		.map((task) => {
			const ans = sim.answers[task.id];
			const mappedPages = pagesByTask.get(task.id) ?? [];
			const rubricText = (task.hiddenRubric ?? [])
				.map(
					(c) =>
						`  - criterionId="${c.id}" (${c.maxPoints} pts): ${c.description}${
							c.alternativeValidApproaches?.length
								? ` [Alternative valid approaches: ${c.alternativeValidApproaches.join("; ")}]`
								: ""
						}`,
				)
				.join("\n");
			return [
				`=== TASK ${task.number} (taskId="${task.id}", maxPoints=${task.maxPoints}) ===`,
				`Title: ${task.title}`,
				`Prompt: ${task.prompt}`,
				`Model Solution: ${task.modelSolution ?? "(none)"}`,
				`Rubric Criteria:\n${rubricText || "  (none)"}`,
				`Learner Typed Answer:\n${ans?.text?.trim() ? ans.text.trim() : "(no typed answer)"}`,
				mappedPages.length > 0
					? `Attached Handwritten / GoodNotes Pages for this task: pages ${mappedPages.map((p) => p.page).join(", ")}`
					: "Attached Handwritten / GoodNotes Pages: none",
			].join("\n");
		})
		.join("\n\n");
}

function normalizeTaskGrade(task: ExamTask, raw: any, existingClarifications: ExamTaskGradeResult["clarifications"] = []): ExamTaskGradeResult {
	const rubricById = new Map((task.hiddenRubric ?? []).map((c) => [c.id, c]));
	const criteria: CriterionGradeResult[] = (task.hiddenRubric ?? []).map((criterion) => {
		const matched = Array.isArray(raw?.criteria)
			? raw.criteria.find((c: any) => String(c.criterionId) === criterion.id)
			: undefined;
		const status =
			matched?.status === "full" ||
			matched?.status === "partial" ||
			matched?.status === "missing" ||
			matched?.status === "alternative_accepted"
				? matched.status
				: "missing";
		return {
			criterionId: criterion.id,
			description: criterion.description,
			maxPoints: criterion.maxPoints,
			awardedPoints: Number(matched?.awardedPoints ?? 0),
			status,
			feedback: String(matched?.feedback ?? (status === "missing" ? "Criterion not addressed." : "Evaluated.")).trim(),
		};
	});

	// Preserve any extra criteria if rubric was empty
	if (criteria.length === 0 && Array.isArray(raw?.criteria)) {
		for (const c of raw.criteria) {
			criteria.push({
				criterionId: String(c.criterionId ?? "c1"),
				description: rubricById.get(String(c.criterionId))?.description ?? "Overall solution",
				maxPoints: task.maxPoints,
				awardedPoints: Number(c.awardedPoints ?? 0),
				status: c.status ?? "partial",
				feedback: String(c.feedback ?? "").trim(),
			});
		}
	}

	return {
		taskId: task.id,
		maxPoints: task.maxPoints,
		awardedPoints: Number(raw?.awardedPoints ?? 0),
		errorSplit: {
			conceptual: Math.max(0, Number(raw?.errorSplit?.conceptual ?? 0)),
			execution: Math.max(0, Number(raw?.errorSplit?.execution ?? 0)),
			careless: Math.max(0, Number(raw?.errorSplit?.careless ?? 0)),
			omitted: Math.max(0, Number(raw?.errorSplit?.omitted ?? 0)),
		},
		...(typeof raw?.recognizedWork === "string" && raw.recognizedWork.trim()
			? { recognizedWork: raw.recognizedWork.trim() }
			: {}),
		needsReview: Boolean(raw?.needsReview),
		...(typeof raw?.uncertaintyReason === "string" && raw.uncertaintyReason.trim()
			? { uncertaintyReason: raw.uncertaintyReason.trim() }
			: {}),
		missClass: (raw?.missClass ?? null) as MissClass | null,
		criteria,
		summaryFeedback: String(raw?.summaryFeedback ?? "Graded against rubric.").trim(),
		clarifications: existingClarifications,
	};
}

export async function gradeMockExamSubmission(opts: {
	sim: MockExamSimulation;
	pages?: GraderPageAttachment[];
	engine: PiEngine;
	signal?: AbortSignal;
}): Promise<ExamGradingResult> {
	const pages = opts.pages ?? [];
	const pagesByTask = new Map<string, GraderPageAttachment[]>();
	for (const p of pages) {
		const targetTasks = p.taskIds.length > 0 ? p.taskIds : opts.sim.tasks.map((t) => t.id);
		for (const tid of targetTasks) {
			const list = pagesByTask.get(tid) ?? [];
			list.push(p);
			pagesByTask.set(tid, list);
		}
	}

	const headerText = [
		`Grade this submitted practice exam: "${opts.sim.title}" (Subject: ${opts.sim.subject}).`,
		`Permitted aids: ${opts.sim.permittedAids.join(", ") || "none specified"}.`,
		"",
		formatTaskPromptBlock(opts.sim, pagesByTask),
	].join("\n");

	const contentBlocks: Array<TextContent | ImageContent> = [{ type: "text", text: headerText }];
	for (const p of pages) {
		contentBlocks.push({
			type: "text",
			text: `\n--- GoodNotes / Uploaded Page ${p.page} (mapped to tasks: ${p.taskIds.join(", ") || "all"}) ---${
				p.textExcerpt ? `\nExtracted text layer: ${p.textExcerpt.slice(0, 1200)}` : ""
			}`,
		});
		if (p.pngBase64) {
			contentBlocks.push({
				type: "image",
				data: p.pngBase64,
				mimeType: p.mimeType ?? "image/png",
			});
		}
	}

	const userMessage: UserMessage = {
		role: "user",
		content: contentBlocks,
		timestamp: Date.now(),
	};

	let submitted: { overallFeedback: string; taskResults: ExamTaskGradeResult[] } | undefined;
	const taskById = new Map(opts.sim.tasks.map((t) => [t.id, t]));
	const toolName = "submit_exam_grading";

	const submitTool: AgentTool<any> = {
		name: toolName,
		label: toolName,
		description: "Submit rubric-based grading results for every task in the practice exam.",
		parameters: ExamGradingSubmitSchema,
		prepareArguments: (args) => healEncodedArguments(args, ExamGradingSubmitSchema) as never,
		execute: async (_id, input) => {
			const rawResults: any[] = Array.isArray(input?.taskResults) ? input.taskResults : [];
			const missing = opts.sim.tasks.filter((t) => !rawResults.some((r) => String(r.taskId) === t.id));
			if (missing.length > 0) {
				return invalidInputResult(toolName, [
					`Missing taskResults for taskId(s): ${missing.map((m) => m.id).join(", ")}. Include every task.`,
				]);
			}
			const normalized: ExamTaskGradeResult[] = rawResults
				.map((r) => {
					const task = taskById.get(String(r.taskId));
					return task ? normalizeTaskGrade(task, r) : null;
				})
				.filter((r): r is ExamTaskGradeResult => r !== null);

			submitted = {
				overallFeedback: String(input?.overallFeedback ?? "Practice exam graded.").trim(),
				taskResults: normalized,
			};
			return toToolResult({ accepted: true, tasksGraded: normalized.length });
		},
	};

	let modelStamp = `${opts.engine.model.provider}:${opts.engine.model.id}`;
	await runSubagent([submitTool], {
		role: "examGrader",
		engine: opts.engine,
		systemPrompt: GRADER_SYSTEM_PROMPT,
		messages: [userMessage],
		maxTurns: 4,
		abortSignal: opts.signal,
		onAssistantMessage: (m) => {
			modelStamp = `${m.provider}:${m.model}`;
		},
		shouldStop: (_msg, toolResults) => toolResults.some((r) => r.toolName === toolName && !r.isError),
	});

	if (!submitted) {
		throw new Error("Practice exam grader did not return a valid structured grading submission.");
	}

	return recalculateExamGrading(opts.sim.tasks, submitted.taskResults, {
		gradedAt: new Date().toISOString(),
		model: modelStamp,
		overallFeedback: submitted.overallFeedback,
	});
}

export async function clarifyAndRegradeExamTask(opts: {
	sim: MockExamSimulation;
	task: ExamTask;
	previousResult: ExamTaskGradeResult;
	learnerClarification: string;
	pages?: GraderPageAttachment[];
	engine: PiEngine;
	signal?: AbortSignal;
}): Promise<ExamTaskGradeResult> {
	const pages = opts.pages ?? [];
	const ans = opts.sim.answers[opts.task.id];
	const rubricText = (opts.task.hiddenRubric ?? [])
		.map((c) => `- criterionId="${c.id}" (${c.maxPoints} pts): ${c.description}`)
		.join("\n");

	const promptText = [
		`Re-check grading for Task ${opts.task.number}: "${opts.task.title}" (taskId="${opts.task.id}", maxPoints=${opts.task.maxPoints}).`,
		`Prompt: ${opts.task.prompt}`,
		`Model Solution: ${opts.task.modelSolution ?? "(none)"}`,
		`Rubric:\n${rubricText}`,
		`Learner Typed Answer: ${ans?.text?.trim() || "(none)"}`,
		`Previous Grading: ${opts.previousResult.awardedPoints}/${opts.task.maxPoints} pts — "${opts.previousResult.summaryFeedback}"`,
		opts.previousResult.recognizedWork ? `Previous Recognized Work: ${opts.previousResult.recognizedWork}` : "",
		`Learner Clarification / Handwriting Transcription:\n${opts.learnerClarification}`,
		"Re-evaluate objectively based on the clarification and any attached pages. Accept equivalent valid methods. Call submit_task_regrade.",
	]
		.filter(Boolean)
		.join("\n\n");

	const contentBlocks: Array<TextContent | ImageContent> = [{ type: "text", text: promptText }];
	for (const p of pages) {
		if (p.pngBase64) {
			contentBlocks.push({ type: "image", data: p.pngBase64, mimeType: p.mimeType ?? "image/png" });
		}
	}

	let updated: ExamTaskGradeResult | undefined;
	const toolName = "submit_task_regrade";

	const submitTool: AgentTool<any> = {
		name: toolName,
		label: toolName,
		description: "Submit updated grading for this single exam task after learner clarification.",
		parameters: ClarifyTaskSubmitSchema,
		prepareArguments: (args) => healEncodedArguments(args, ClarifyTaskSubmitSchema) as never,
		execute: async (_id, input) => {
			if (!input?.taskResult) return invalidInputResult(toolName, ["taskResult is required"]);
			updated = normalizeTaskGrade(opts.task, { ...input.taskResult, taskId: opts.task.id }, opts.previousResult.clarifications);
			return toToolResult({ accepted: true });
		},
	};

	await runSubagent([submitTool], {
		role: "examGrader",
		engine: opts.engine,
		systemPrompt: GRADER_SYSTEM_PROMPT,
		messages: [{ role: "user", content: contentBlocks, timestamp: Date.now() }],
		maxTurns: 3,
		abortSignal: opts.signal,
		shouldStop: (_msg, toolResults) => toolResults.some((r) => r.toolName === toolName && !r.isError),
	});

	if (!updated) throw new Error("Re-grader did not submit an updated task grade.");
	return updated;
}
