import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createAssistantMessageEventStream, type AssistantMessage, type Model } from "@earendil-works/pi-ai";
import type { PiEngine } from "../src/agent/models.ts";
import { gradeMockExamSubmission } from "../src/agent/subagents/exam-grader.ts";
import { hasForbiddenPsychologizing, runMemoryCurator } from "../src/agent/subagents/memory-curator.ts";
import type { MockExamSimulation } from "../src/core/index.ts";

function fakeModel(id = "golden-eval-mock"): Model<any> {
	return {
		id,
		name: id,
		api: "openai-responses",
		provider: "mock",
		baseUrl: "http://mock.invalid",
		reasoning: false,
		input: ["text", "image"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 128_000,
		maxTokens: 4096,
	};
}

function mockEngine(calls: Array<{ name: string; arguments: Record<string, unknown> }>): PiEngine {
	let idx = 0;
	const model = fakeModel();
	return {
		model,
		level: "off",
		streamFn: () => {
			const stream = createAssistantMessageEventStream();
			const call = calls[Math.min(idx++, calls.length - 1)]!;
			const message: AssistantMessage = {
				role: "assistant",
				content: [{ type: "toolCall", id: `gc_${idx}`, name: call.name, arguments: call.arguments as any }],
				api: model.api,
				provider: model.provider,
				model: model.id,
				usage: { input: 100, output: 50, cacheRead: 0, cacheWrite: 0, totalTokens: 150, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				stopReason: "toolUse",
				timestamp: Date.now(),
			};
			queueMicrotask(() => {
				stream.push({ type: "done", reason: "toolUse", message });
				stream.end(message);
			});
			return stream;
		},
	};
}

function goldenFixtureSim(): MockExamSimulation {
	const now = "2026-11-24T10:00:00Z";
	return {
		id: "golden-sim-1",
		title: "Golden Evaluation Exam",
		subject: "Mathematics",
		sourceMode: "prompt",
		status: "submitted",
		durationMinutes: 45,
		permittedAids: [],
		instructions: "Show all steps.",
		tasks: [
			{
				id: "t-sign-error",
				number: 1,
				title: "Sign Error Partial Credit",
				prompt: "Compute derivative of f(x) = cos(2x).",
				maxPoints: 4,
				estimatedMinutes: 5,
				operators: ["compute"],
				competencyIds: ["c1"],
				hiddenRubric: [
					{ id: "r1", description: "Applies chain rule factor 2", maxPoints: 2 },
					{ id: "r2", description: "Correct negative sign on -sin(2x)", maxPoints: 2 },
				],
				modelSolution: "f'(x) = -2 sin(2x)",
			},
			{
				id: "t-alt-method",
				number: 2,
				title: "Equivalent Alternative Method",
				prompt: "Evaluate lim_{x->0} (e^x - 1) / x.",
				maxPoints: 4,
				estimatedMinutes: 5,
				operators: ["evaluate"],
				competencyIds: ["c2"],
				hiddenRubric: [
					{
						id: "r3",
						description: "Valid limit derivation",
						maxPoints: 4,
						alternativeValidApproaches: ["L'Hopital's Rule", "Taylor series expansion", "Definition of derivative of e^x at 0"],
					},
				],
				modelSolution: "Using L'Hopital: lim e^x / 1 = 1.",
			},
			{
				id: "t-handwriting-blurry",
				number: 3,
				title: "Ambiguous Handwritten Proof",
				prompt: "Prove that sqrt(2) is irrational.",
				maxPoints: 6,
				estimatedMinutes: 10,
				operators: ["prove"],
				competencyIds: ["c3"],
				hiddenRubric: [
					{ id: "r4", description: "Assumes reduced fraction p/q", maxPoints: 3 },
					{ id: "r5", description: "Derives contradiction on common factor 2", maxPoints: 3 },
				],
				modelSolution: "Assume sqrt(2)=p/q with gcd(p,q)=1...",
			},
			{
				id: "t-omitted",
				number: 4,
				title: "Unanswered Problem",
				prompt: "Find eigenvalues of [[2,0],[0,3]].",
				maxPoints: 4,
				estimatedMinutes: 5,
				operators: ["compute"],
				competencyIds: ["c4"],
				hiddenRubric: [{ id: "r6", description: "Eigenvalues 2 and 3", maxPoints: 4 }],
				modelSolution: "lambda = 2, 3.",
			},
		],
		answers: {
			"t-sign-error": { taskId: "t-sign-error", text: "f'(x) = +2 sin(2x)", attachmentIds: [], flagged: false, updatedAt: now },
			"t-alt-method": { taskId: "t-alt-method", text: "Taylor series: (1 + x + x^2/2 - 1)/x = 1 + x/2 -> 1", attachmentIds: [], flagged: false, updatedAt: now },
			"t-handwriting-blurry": { taskId: "t-handwriting-blurry", text: "", attachmentIds: [], flagged: false, updatedAt: now },
			"t-omitted": { taskId: "t-omitted", text: "", attachmentIds: [], flagged: false, updatedAt: now },
		},
		elapsedSeconds: 900,
		createdAt: now,
		updatedAt: now,
	};
}

describe("Wave 5 — Golden Grading & Curator Evaluation Suite (Deterministic Mock CI)", () => {
	it("verifies partial credit, alternative method acceptance, handwritten needsReview, and omission handling", async () => {
		const sim = goldenFixtureSim();
		const engine = mockEngine([
			{
				name: "submit_exam_grading",
				arguments: {
					overallFeedback: "Strong conceptual mastery on limits via Taylor series; minor sign slip on Task 1; Task 3 handwriting requires learner check.",
					taskResults: [
						{
							taskId: "t-sign-error",
							awardedPoints: 2,
							errorSplit: { conceptual: 0, execution: 0, careless: 2, omitted: 0 },
							needsReview: false,
							missClass: "careless",
							criteria: [
								{ criterionId: "r1", awardedPoints: 2, status: "full", feedback: "Chain rule factor 2 applied correctly." },
								{ criterionId: "r2", awardedPoints: 0, status: "missing", feedback: "Dropped minus sign in derivative of cos." },
							],
							summaryFeedback: "Chain rule is right; sign flip on cos derivative.",
						},
						{
							taskId: "t-alt-method",
							awardedPoints: 4,
							errorSplit: { conceptual: 0, execution: 0, careless: 0, omitted: 0 },
							needsReview: false,
							missClass: null,
							criteria: [
								{ criterionId: "r3", awardedPoints: 4, status: "alternative_accepted", feedback: "Taylor expansion is a valid equivalent method." },
							],
							summaryFeedback: "Full credit via Taylor expansion.",
						},
						{
							taskId: "t-handwriting-blurry",
							awardedPoints: 3,
							errorSplit: { conceptual: 0, execution: 3, careless: 0, omitted: 0 },
							recognizedWork: "Assume sqrt(2)=p/q ... [lower proof step smudged]",
							needsReview: true,
							uncertaintyReason: "Final contradiction line is smudged and illegible.",
							missClass: null,
							criteria: [
								{ criterionId: "r4", awardedPoints: 3, status: "full", feedback: "Setup clearly legible." },
								{ criterionId: "r5", awardedPoints: 0, status: "missing", feedback: "Smudged text — flagged for review." },
							],
							summaryFeedback: "Partial credit; please clarify smudged conclusion.",
						},
						{
							taskId: "t-omitted",
							awardedPoints: 0,
							errorSplit: { conceptual: 0, execution: 0, careless: 0, omitted: 4 },
							needsReview: false,
							missClass: "structural",
							criteria: [{ criterionId: "r6", awardedPoints: 0, status: "missing", feedback: "No answer provided." }],
							summaryFeedback: "Task left blank.",
						},
					],
				},
			},
		]);

		const result = await gradeMockExamSubmission({ sim, engine });
		assert.equal(result.totalMaxPoints, 18);
		assert.equal(result.totalAwardedPoints, 9);
		assert.equal(result.needsReviewCount, 1);

		const signRes = result.taskResults.find((r) => r.taskId === "t-sign-error")!;
		assert.equal(signRes.awardedPoints, 2);
		assert.equal(signRes.errorSplit.careless, 2);
		assert.equal(signRes.errorSplit.conceptual, 0);

		const altRes = result.taskResults.find((r) => r.taskId === "t-alt-method")!;
		assert.equal(altRes.awardedPoints, 4);
		assert.equal(altRes.criteria[0]!.status, "alternative_accepted");

		const blurRes = result.taskResults.find((r) => r.taskId === "t-handwriting-blurry")!;
		assert.equal(blurRes.needsReview, true);
		assert.ok(blurRes.recognizedWork && blurRes.uncertaintyReason);

		const blankRes = result.taskResults.find((r) => r.taskId === "t-omitted")!;
		assert.equal(blankRes.awardedPoints, 0);
		assert.equal(blankRes.errorSplit.omitted, 4);
	});

	it("enforces anti-psychologizing guardrails in the Memory Curator golden suite", async () => {
		assert.equal(hasForbiddenPsychologizing("Student is a visual learner with low motivation"), true);
		assert.equal(hasForbiddenPsychologizing("Drops negative sign when applying integration by parts twice"), false);

		const engine = mockEngine([
			{
				name: "submit_memory_diff",
				arguments: {
					summary: "Bad psychologizing attempt",
					watchpointUpserts: [],
					watchpointResolutions: [],
					observationUpserts: [
						{
							kind: "observed_pattern",
							scope: "general",
							competencyIds: ["c1"],
							statement: "Learner has an anxious personality under time pressure",
							falsificationCondition: "Completes timed test",
							evidenceIds: ["e1"],
						},
					],
				},
			},
			{
				name: "submit_memory_diff",
				arguments: {
					summary: "Clean falsifiable pattern",
					watchpointUpserts: [],
					watchpointResolutions: [],
					observationUpserts: [
						{
							kind: "effective_scaffold",
							scope: "subject",
							subject: "Mathematics",
							competencyIds: ["c1"],
							statement: "Writing out u, du, dv, v explicitly in a 2x2 table eliminated sign errors.",
							falsificationCondition: "Sign errors persist even when writing the explicit 2x2 table on two fresh problems.",
							evidenceIds: ["e1"],
						},
					],
				},
			},
		]);

		const curated = await runMemoryCurator({
			engine,
			competencies: [],
			evidence: [
				{
					id: "e1",
					dedupeKey: "k1",
					at: "2026-11-24T10:00:00Z",
					sourceKind: "practice",
					subject: "Mathematics",
					topic: "Integration by Parts",
					competencyIds: ["c1"],
					promptSummary: "Integrate x e^x",
					original: { outcome: "solved", rung: "R0", missClass: null, verdict: "Solved cleanly", gradingMethod: "ai_assessment" },
					adjustments: [],
				},
			],
			watchpoints: [],
			observations: [],
		});
		assert.equal(curated.observationUpserts.length, 1);
		assert.ok(curated.observationUpserts[0]!.statement.includes("2x2 table"));
	});
});
