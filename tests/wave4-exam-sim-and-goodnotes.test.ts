import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { createAssistantMessageEventStream, type AssistantMessage, type Model } from "@earendil-works/pi-ai";
import type { PiEngine } from "../src/agent/models.ts";
import { renderExamPaperHtml } from "../src/core/index.ts";

// Isolate LH_DATA_DIR BEFORE importing server modules.
const isolatedDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-wave4-test-"));
process.env.LH_DATA_DIR = isolatedDataDir;

after(() => {
	fs.rmSync(isolatedDataDir, { recursive: true, force: true });
});

function fakeVisionModel(id = "mock-grader-vision"): Model<any> {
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

function scriptedToolEngine(calls: Array<{ name: string; arguments: Record<string, unknown> }>): PiEngine {
	let idx = 0;
	const model = fakeVisionModel();
	return {
		model,
		level: "off",
		streamFn: () => {
			const stream = createAssistantMessageEventStream();
			const call = calls[Math.min(idx++, calls.length - 1)]!;
			const message: AssistantMessage = {
				role: "assistant",
				content: [{ type: "toolCall", id: `tc_${idx}`, name: call.name, arguments: call.arguments as any }],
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

/** Minimal valid 1-page PDF buffer containing text "Task 1" so pdfjs inspects it cleanly. */
function makeMinimalPdfBytes(): Buffer {
	const content = "BT /F1 12 Tf 72 720 Td (Task 1 Handwritten Answer) Tj ET";
	const objs = [
		"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
		"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
		"3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n",
		`4 0 obj\n<< /Length ${content.length} >>\nstream\n${content}\nendstream\nendobj\n`,
		"5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
	];
	let pdf = "%PDF-1.4\n";
	const offsets: number[] = [0];
	for (const obj of objs) {
		offsets.push(Buffer.byteLength(pdf, "utf8"));
		pdf += obj;
	}
	const xrefOffset = Buffer.byteLength(pdf, "utf8");
	pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
	for (let i = 1; i <= objs.length; i++) {
		pdf += `${String(offsets[i]!).padStart(10, "0")} 00000 n \n`;
	}
	pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
	return Buffer.from(pdf, "utf8");
}

describe("Wave 4 — M5 Practice Exam Runner, Strict Rubric Guard, PDF Export & GoodNotes Workflow", () => {
	it("strictly strips hiddenRubric and modelSolution before submission and never leaks them in A4 exam paper HTML/PDF", async () => {
		const { createMockExamSimulation, getExamSimulationForClient, getRawExamSimulation } = await import("../src/server/exam-sim.ts");
		const { exportExamPaper, examPdfRendererOverride } = await import("../src/server/exam-pdf-export.ts");

		const created = await createMockExamSimulation({
			title: "Linear Algebra Midterm Mock",
			subject: "Linear Algebra",
			durationMinutes: 45,
			templateOnly: true,
			topics: ["Eigenvalues & Eigenvectors", "Orthogonal Projections"],
		});

		// Raw store record has hiddenRubric and modelSolution
		const raw = getRawExamSimulation(created.id)!;
		assert.equal(raw.tasks.length, 2);
		assert.ok((raw.tasks[0]!.hiddenRubric?.length ?? 0) >= 1);
		assert.ok(Boolean(raw.tasks[0]!.modelSolution));

		// Client view MUST NOT contain hiddenRubric or modelSolution before submission
		const clientView = getExamSimulationForClient(created.id)!;
		for (const t of clientView.tasks) {
			assert.equal(t.hiddenRubric, undefined);
			assert.equal(t.modelSolution, undefined);
		}

		// Clean A4 paper HTML MUST NOT leak rubric or model solution
		const paperHtml = renderExamPaperHtml(clientView, { gridStyle: "squared" });
		assert.ok(paperHtml.includes("Eigenvalues &amp; Eigenvectors"));
		assert.ok(!paperHtml.includes(raw.tasks[0]!.modelSolution!));
		assert.ok(!paperHtml.includes(raw.tasks[0]!.hiddenRubric![0]!.description));

		// PDF export succeeds when Chromium renderer returns bytes, and falls back gracefully when unavailable
		examPdfRendererOverride.current = async () => Buffer.from("%PDF-1.4\n%mock-pdf\n", "utf8");
		const pdfResult = await exportExamPaper(clientView, { gridStyle: "lined" });
		assert.equal(pdfResult.mode, "pdf");
		assert.ok(pdfResult.pdfBytes && pdfResult.pdfBytes.toString("utf8").startsWith("%PDF-"));

		examPdfRendererOverride.current = async () => null;
		const fallbackResult = await exportExamPaper(clientView, { gridStyle: "squared" });
		assert.equal(fallbackResult.mode, "html_fallback");
		assert.ok(fallbackResult.html.includes("Print / Save as PDF"));
		examPdfRendererOverride.current = undefined;
	});

	it("survives reload via server autosave, grades GoodNotes PDF with needsReview + clarify + override, and commits to M1 Memory only on explicit confirmation", async () => {
		const {
			attachGoodNotesPdfToSimulation,
			clarifyExamSimulationTask,
			commitExamSimulationToMemory,
			createMockExamSimulation,
			getExamSimulationForClient,
			getRawExamSimulation,
			overrideExamSimulationTaskScore,
			saveExamSimulationDraft,
			submitAndGradeExamSimulation,
		} = await import("../src/server/exam-sim.ts");
		const { storeAttachment } = await import("../src/server/attachments.ts");
		const { stores } = await import("../src/server/stores.ts");

		const sim = await createMockExamSimulation({
			title: "Calculus Check",
			subject: "Calculus",
			durationMinutes: 30,
			templateOnly: true,
			topics: ["Integration by Parts", "L'Hopital Rule"],
		});

		const raw = getRawExamSimulation(sim.id)!;
		const t1 = raw.tasks[0]!;
		const t2 = raw.tasks[1]!;

		// 1. Autosave answers, flags & elapsed timer → reload from disk
		saveExamSimulationDraft(sim.id, {
			elapsedSeconds: 420,
			answers: {
				[t1.id]: { text: "Set u = x, dv = e^x dx -> x e^x - e^x + C", flagged: true },
			},
		});
		const reloaded = getExamSimulationForClient(sim.id)!;
		assert.equal(reloaded.elapsedSeconds, 420);
		assert.equal(reloaded.answers[t1.id]?.flagged, true);
		assert.ok(reloaded.answers[t1.id]?.text.includes("x e^x"));

		// 2. Attach GoodNotes solved PDF → inspect pages & map cleanly
		const storedPdf = storeAttachment({
			bytes: makeMinimalPdfBytes(),
			filename: "solved-goodnotes.pdf",
			mimeType: "application/pdf",
		});
		const withPdf = await attachGoodNotesPdfToSimulation(sim.id, storedPdf.ref.id);
		assert.ok(withPdf?.goodNotesUpload);
		assert.equal(withPdf!.goodNotesUpload!.pageCount, 1);
		assert.ok(withPdf!.goodNotesUpload!.pages[0]!.taskIds.includes(t1.id));

		// 3. Submit & grade with deterministic mock Vision engine (including recognizedWork + needsReview + alternative_accepted)
		const graderEngine = scriptedToolEngine([
			{
				name: "submit_exam_grading",
				arguments: {
					overallFeedback: "Solid setup on Task 1 using an equivalent tabular method; Task 2 handwriting was partly cut off.",
					taskResults: [
						{
							taskId: t1.id,
							awardedPoints: 6,
							errorSplit: { conceptual: 0, execution: 0, careless: 0, omitted: 0 },
							recognizedWork: "Tabular method: u=x -> 1 -> 0; dv=e^x -> e^x -> e^x; result x e^x - e^x + C",
							needsReview: false,
							missClass: null,
							criteria: (t1.hiddenRubric ?? []).map((c, idx) => ({
								criterionId: c.id,
								awardedPoints: c.maxPoints,
								status: idx === 1 ? "alternative_accepted" : "full",
								feedback: idx === 1 ? "Equivalent tabular integration accepted for full credit." : "Correct.",
							})),
							summaryFeedback: "Full credit via equivalent tabular integration.",
						},
						{
							taskId: t2.id,
							awardedPoints: 2,
							errorSplit: { conceptual: 2, execution: 2, careless: 0, omitted: 0 },
							recognizedWork: "lim (x->0) sin(x)/x = [illegible denominator]",
							needsReview: true,
							uncertaintyReason: "Bottom line of handwriting was blurry/cropped.",
							missClass: "execution",
							criteria: (t2.hiddenRubric ?? []).map((c, idx) => ({
								criterionId: c.id,
								awardedPoints: idx === 0 ? c.maxPoints : 0,
								status: idx === 0 ? "full" : "missing",
								feedback: idx === 0 ? "Indeterminate form identified." : "Could not read final steps clearly.",
							})),
							summaryFeedback: "Needs clarification on the unreadable final lines.",
						},
					],
				},
			},
		]);

		const graded = await submitAndGradeExamSimulation(sim.id, { engine: graderEngine });
		assert.ok(graded?.grading);
		assert.equal(graded!.status, "graded");
		assert.equal(graded!.grading!.totalAwardedPoints, 8);
		assert.equal(graded!.grading!.totalMaxPoints, 12);
		assert.equal(graded!.grading!.needsReviewCount, 1);
		assert.ok(graded!.grading!.taskResults[0]!.recognizedWork?.includes("Tabular method"));

		// Verify NOTHING was committed to M1 Learner Memory before explicit user confirmation!
		assert.equal(stores.learnerStore.readEvidence().filter((e) => e.examSimId === sim.id).length, 0);

		// 4. Learner clarifies Task 2 handwriting → AI re-checks and updates score
		const regradeEngine = scriptedToolEngine([
			{
				name: "submit_task_regrade",
				arguments: {
					taskResult: {
						taskId: t2.id,
						awardedPoints: 5,
						errorSplit: { conceptual: 0, execution: 0, careless: 1, omitted: 0 },
						recognizedWork: "Differentiated top & bottom: cos(x)/1 -> cos(0) = 1",
						needsReview: false,
						missClass: "careless",
						criteria: (t2.hiddenRubric ?? []).map((c, idx) => ({
							criterionId: c.id,
							awardedPoints: idx === 2 ? c.maxPoints - 1 : c.maxPoints,
							status: idx === 2 ? "partial" : "full",
							feedback: idx === 2 ? "Correct limit value, minor notation omission." : "Correct.",
						})),
						summaryFeedback: "Updated after handwriting clarification.",
					},
				},
			},
		]);

		const clarified = await clarifyExamSimulationTask(
			sim.id,
			t2.id,
			"The bottom line reads cos(x)/1, evaluated at x=0 giving 1.",
			{ engine: regradeEngine },
		);
		assert.equal(clarified!.grading!.totalAwardedPoints, 11);
		assert.equal(clarified!.grading!.needsReviewCount, 0);

		// 5. Learner manually overrides Task 2 to 6/6 → verify override recorded cleanly
		const overridden = await overrideExamSimulationTaskScore(sim.id, t2.id, 6, "Notation was shown on margin.");
		assert.equal(overridden!.grading!.totalAwardedPoints, 12);

		// 6. Explicit commit to Learner Memory (idempotent on repeat!)
		const firstCommit = await commitExamSimulationToMemory(sim.id);
		assert.ok(firstCommit);
		assert.equal(firstCommit!.evidenceIds.length, 2);

		const secondCommit = await commitExamSimulationToMemory(sim.id);
		assert.equal(secondCommit!.evidenceIds.length, 2);

		const storedEvidence = stores.learnerStore.readEvidence().filter((e) => e.examSimId === sim.id);
		assert.equal(storedEvidence.length, 2, "Idempotent commit must not create duplicate evidence entries");

		// Task 2 had a learner override, so its adjustment MUST carry isManualOverride: true (never counts as spaced R0 proof!)
		const t2Ev = storedEvidence.find((e) => e.examTaskId === t2.id)!;
		assert.equal(t2Ev.adjustments.at(-1)?.isManualOverride, true);
	});
});
