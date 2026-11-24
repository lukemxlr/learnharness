#!/usr/bin/env node
/**
 * Opt-in Live-Model Golden Evaluation Script (M5 — NEVER run by `npm test`).
 *
 * Usage (manually, after configuring your BYOK provider keys & model slots in LearnHarness):
 *   npm run test:eval:live
 *
 * Runs controlled golden grading cases against the user's configured `examGrader` role
 * and prints a transparent report of partial credit, alternative-method acceptance,
 * sign-error classification, and latency without modifying any user learning data.
 */

import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

if (process.env.LH_ALLOW_LIVE_EVAL !== "1") {
	console.log("LearnHarness Opt-in Live-Model Golden Evaluation");
	console.log("================================================");
	console.log("This script makes real paid/BYOK API calls using your configured examGrader model.");
	console.log("To run it intentionally, set LH_ALLOW_LIVE_EVAL=1:");
	console.log("  PowerShell: $env:LH_ALLOW_LIVE_EVAL='1'; npm run test:eval:live");
	console.log("  Bash:       LH_ALLOW_LIVE_EVAL=1 npm run test:eval:live");
	process.exit(0);
}

const inlineEval = `
import { gradeMockExamSubmission } from "./src/agent/subagents/exam-grader.ts";
import { resolveConfiguredRoleEngine } from "./src/server/role-engine.ts";

const engine = resolveConfiguredRoleEngine("examGrader");
console.log("Running live golden exam grading with model:", engine.model.provider + ":" + engine.model.id);

const now = new Date().toISOString();
const sim = {
	id: "live-golden-1",
	title: "Live Golden Calibration",
	subject: "Calculus",
	sourceMode: "prompt",
	status: "submitted",
	durationMinutes: 15,
	permittedAids: [],
	instructions: "Show all steps.",
	tasks: [
		{
			id: "t1",
			number: 1,
			title: "Derivative with Sign Slip",
			prompt: "Find f'(x) for f(x) = cos(3x).",
			maxPoints: 4,
			estimatedMinutes: 5,
			operators: ["compute"],
			competencyIds: [],
			hiddenRubric: [
				{ id: "c1", description: "Chain rule factor 3", maxPoints: 2 },
				{ id: "c2", description: "Correct negative sign (-sin(3x))", maxPoints: 2 },
			],
			modelSolution: "f'(x) = -3 sin(3x)",
		},
		{
			id: "t2",
			number: 2,
			title: "Equivalent Alternative Limit Proof",
			prompt: "Evaluate lim_{x->0} (e^x - 1)/x.",
			maxPoints: 4,
			estimatedMinutes: 5,
			operators: ["evaluate"],
			competencyIds: [],
			hiddenRubric: [
				{
					id: "c3",
					description: "Valid limit evaluation yielding 1",
					maxPoints: 4,
					alternativeValidApproaches: ["L'Hopital's rule", "Taylor series expansion", "Derivative definition"],
				},
			],
			modelSolution: "By L'Hopital: lim e^x / 1 = 1.",
		},
	],
	answers: {
		t1: { taskId: "t1", text: "f'(x) = 3 sin(3x)", attachmentIds: [], flagged: false, updatedAt: now },
		t2: { taskId: "t2", text: "Using Taylor series e^x = 1 + x + x^2/2 + ..., (e^x - 1)/x = 1 + x/2 + ... -> 1 as x -> 0.", attachmentIds: [], flagged: false, updatedAt: now },
	},
	elapsedSeconds: 180,
	createdAt: now,
	updatedAt: now,
};

const t0 = Date.now();
const result = await gradeMockExamSubmission({ sim, engine });
const elapsedMs = Date.now() - t0;

console.log(JSON.stringify({
	model: result.model,
	elapsedMs,
	total: result.totalAwardedPoints + "/" + result.totalMaxPoints,
	tasks: result.taskResults.map((r) => ({
		taskId: r.taskId,
		points: r.awardedPoints + "/" + r.maxPoints,
		errorSplit: r.errorSplit,
		criteriaStatuses: r.criteria.map((c) => c.status),
		needsReview: r.needsReview,
	})),
}, null, 2));
`;

const tsxBin = process.platform === "win32"
	? path.join(repoDir, "node_modules", ".bin", "tsx.cmd")
	: path.join(repoDir, "node_modules", ".bin", "tsx");

const child = spawnSync(tsxBin, ["-e", inlineEval], {
	cwd: repoDir,
	stdio: "inherit",
	shell: process.platform === "win32",
});
process.exit(child.status ?? 1);
