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

const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { closeAllAppDbs } = await import("../src/store/sqlite/db.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
const boot = bootstrapProfileStorage(isolatedDataDir);
assert.equal(boot.ok, true, boot.ok ? "" : `bootstrap failed (${boot.code}): ${boot.error}`);

after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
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

function scriptedToolEngine(calls: Array<{ name: string; arguments: Record<string, unknown> }>, observe?: (request: unknown) => void): PiEngine {
	let idx = 0;
	const model = fakeVisionModel();
	return {
		model,
		level: "off",
		streamFn: (_model, request) => {
			observe?.(request);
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

/** Minimal valid 1-page PDF buffer containing text "Task 1" (>=40 chars so pdfjs classifies it as non-empty text). */
function makeMinimalPdfBytes(): Buffer {
	const content = "BT /F1 12 Tf 72 720 Td (Task 1 Handwritten Answer: Set u = x and dv = e^x dx, giving x e^x - e^x + C) Tj ET";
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
	it("keeps the latest autosave when an older request reaches the draft route after reload", async () => {
		const { createMockExamSimulation } = await import("../src/server/exam-sim.ts");
		const { PUT } = await import("../app/api/exams/simulations/[id]/draft/route.ts");
		const sim = await createMockExamSimulation({
			sourceMode: "prompt", title: "Autosave ordering", subject: "Math", topics: ["Fractions"], templateOnly: true,
		});
		const taskId = sim.tasks[0]!.id;
		const put = async (text: string, updatedAt: string, elapsedSeconds: number) => {
			const response = await PUT(new Request(`http://localhost/api/exams/simulations/${sim.id}/draft`, {
				method: "PUT",
				body: JSON.stringify({ answers: { [taskId]: { text, updatedAt } }, elapsedSeconds }),
			}), { params: Promise.resolve({ id: sim.id }) });
			assert.equal(response.status, 200);
			return (await response.json()).simulation;
		};
		const editedAt = Date.parse(sim.answers[taskId]!.updatedAt) + 2;
	await new Promise<void>((resolve) => setTimeout(resolve, 10));
	const earlier = await put("Earlier answer", new Date(editedAt - 1).toISOString(), 30);
	assert.equal(earlier.answers[taskId].text, "Earlier answer");
		const latest = await put("Recovered answer", new Date(editedAt).toISOString(), 35);
		assert.equal(latest.answers[taskId].text, "Recovered answer");
		const afterLateSave = await put("Older answer", new Date(editedAt - 1).toISOString(), 30);
		assert.equal(afterLateSave.answers[taskId].text, "Recovered answer");
		assert.equal(afterLateSave.elapsedSeconds, 35);
	});

	it("distinguishes a late draft after grading and a replaced PDF from invalid input", async () => {
		const { createMockExamSimulation, getRawExamSimulation } = await import("../src/server/exam-sim.ts");
		const { recalculateExamGrading } = await import("../src/core/index.ts");
		const { stores } = await import("../src/server/stores.ts");
		const { PUT } = await import("../app/api/exams/simulations/[id]/draft/route.ts");
		const { id } = await createMockExamSimulation({ subject: "Math", topics: ["Algebra"], templateOnly: true });
		const sim = getRawExamSimulation(id)!;
		const put = (body: object) => PUT(new Request("http://localhost/draft", {
			method: "PUT", body: JSON.stringify(body),
		}), { params: Promise.resolve({ id }) });
		assert.equal((await put({ elapsedSeconds: -1 })).status, 400);
		assert.equal((await put({ goodNotesPages: [], goodNotesAttachmentId: "old" })).status, 409);
		const grading = recalculateExamGrading(sim.tasks, [], { gradedAt: sim.updatedAt, model: "mock", overallFeedback: "Review" });
		stores.examSimStore.saveSimulation({ ...sim, status: "graded", submittedAt: sim.updatedAt, grading });
		const before = getRawExamSimulation(id);
		const response = await put({ answers: { [sim.tasks[0]!.id]: { text: "late" } } });
		assert.deepEqual(getRawExamSimulation(id), before);
		assert.equal(response.status, 409);
	});

	for (const correct of [true, false]) {
		it(`preserves the original error category when a ${correct ? "correct" : "wrong"} answer is overridden before commit`, async () => {
			const { createMockExamSimulation, getRawExamSimulation, overrideExamSimulationTaskScore, commitExamSimulationToMemory } =
				await import("../src/server/exam-sim.ts");
			const { buildEvidenceEntriesFromExamSim, recalculateExamGrading } = await import("../src/core/index.ts");
			const { stores } = await import("../src/server/stores.ts");
			const { id } = await createMockExamSimulation({ subject: "Math", topics: ["Algebra"], taskCount: 1, templateOnly: true });
			const sim = getRawExamSimulation(id)!;
			const task = sim.tasks[0]!;
			const grading = recalculateExamGrading(sim.tasks, [{
				taskId: task.id, awardedPoints: correct ? task.maxPoints : 0, maxPoints: task.maxPoints,
				missClass: correct ? null : "execution", needsReview: false, criteria: [], clarifications: [],
				summaryFeedback: correct ? "Correct" : "Calculation error",
				errorSplit: { conceptual: 0, execution: correct ? 0 : task.maxPoints, careless: 0, omitted: 0 },
			}], { gradedAt: sim.updatedAt, model: "mock", overallFeedback: "Review" });
			stores.examSimStore.saveSimulation({ ...sim, status: "graded", submittedAt: sim.updatedAt, grading });
			const before = buildEvidenceEntriesFromExamSim(getRawExamSimulation(id)!, new Map())[0]!.original;
			assert.equal(before.missClass, correct ? null : "execution");
			await overrideExamSimulationTaskScore(id, task.id, correct ? 0 : task.maxPoints, "Reviewed");
			const committed = await commitExamSimulationToMemory(id);
			const evidence = stores.learnerStore.getEvidence(committed!.evidenceIds[0]!)!;
			assert.equal(evidence.examTaskId, task.id);
			assert.deepEqual(evidence.original, before);
			const adjusted = evidence.adjustments[0]!.newAssessment!;
			assert.equal(adjusted.outcome, correct ? "incorrect" : "solved");
			assert.equal(adjusted.score, correct ? 0 : 1);
			assert.equal(adjusted.missClass, correct ? "structural" : null);
		});
	}

	it("carries a renamed Library item through a goal, practice exam, memory, activity, and the dashboard", async () => {
		const {
			commitExamSimulationToMemory, createMockExamSimulation, getExamSimulationForClient,
			getRawExamSimulation, saveExamSimulationDraft, submitAndGradeExamSimulation,
		} = await import("../src/server/exam-sim.ts");
		const { createGoal, launchGoalSession, updateGoal } = await import("../src/server/goals.ts");
		const { getActivityInsights } = await import("../src/server/activity-index.ts");
		const { getDashboardSnapshot } = await import("../src/server/dashboard.ts");
		const { stores } = await import("../src/server/stores.ts");
		const { uploadToLibrary, moveOrRenameLibraryEntry } = await import("../src/server/library.ts");
		const { added: [file] } = await uploadToLibrary({
			dataDir: isolatedDataDir,
			files: [{ relativePath: "Original.md", bytes: Buffer.from("# Fractions\nThe sample denominator is seventeen.") }],
		});
		assert.ok(file);
		const goal = createGoal({
			kind: "learning_goal", title: "Fractions Library Goal", subject: "Fractions", topics: ["Compare fractions"],
		});
		const ref = { id: file.id, kind: "file" as const, labelSnapshot: "Original.md" };
		updateGoal(goal.id, { libraryRefs: [ref] });
		const node = goal.nodes[0]!;
		const { chatId } = launchGoalSession(goal.id, { mode: "practice", nodeId: node.id });
		assert.deepEqual(stores.chatStore.getChat(chatId)?.settings?.libraryAccess, { mode: "selected", allowedIds: [file.id] });
		await moveOrRenameLibraryEntry(file.id, { name: "Revised.md", dataDir: isolatedDataDir });
		let prompt = "";
		const engine = scriptedToolEngine([{ name: "submit_exam_paper", arguments: {
			title: "Fractions practice",
			instructions: "Show your steps.",
			permittedAids: [],
			tasks: [{
				title: "Compare fractions",
				prompt: "Explain how to compare 3/17 and 4/17.",
				maxPoints: 2,
				estimatedMinutes: 3,
				roadmapNodeId: node.id,
				competencyIds: node.competencyIds,
				hiddenRubric: [{ description: "Compares numerators over a common denominator", maxPoints: 2 }],
				modelSolution: "The denominators are equal, so compare the numerators.",
			}],
		} }], (request) => { prompt += JSON.stringify(request); });
		const simulation = await createMockExamSimulation({ goalId: goal.id, taskCount: 1 }, { engine });
		assert.match(prompt, /sample denominator is seventeen/);
		assert.deepEqual(simulation.sourceLibraryRefs, [ref]);
		const coverage = getExamSimulationForClient(simulation.id)?.sourceCoverage?.[0];
		assert.equal(coverage?.sourceId, file.id);
		assert.equal(coverage?.displayName, "library://Revised.md");
		assert.equal(coverage?.status, "full");
		const task = getRawExamSimulation(simulation.id)!.tasks[0]!;
		saveExamSimulationDraft(simulation.id, {
			elapsedSeconds: 180,
			answers: { [task.id]: { text: "Both denominators are 17, so 4/17 is larger." } },
		});
		const graded = await submitAndGradeExamSimulation(simulation.id, {
			engine: scriptedToolEngine([{ name: "submit_exam_grading", arguments: {
				overallFeedback: "Correct comparison.",
				taskResults: [{
					taskId: task.id, awardedPoints: 2, needsReview: false, missClass: null,
					errorSplit: { conceptual: 0, execution: 0, careless: 0, omitted: 0 },
					criteria: task.hiddenRubric!.map((criterion) => ({
						criterionId: criterion.id, awardedPoints: criterion.maxPoints, status: "full", feedback: "Correct.",
					})),
					summaryFeedback: "Correct.",
				}],
			} }]),
		});
		assert.equal(graded?.grading?.totalAwardedPoints, 2);
		assert.equal(stores.learnerStore.readEvidence().some((entry) => entry.examSimId === simulation.id), false);
		await commitExamSimulationToMemory(simulation.id);
		const evidence = stores.learnerStore.readEvidence().find((entry) => entry.examSimId === simulation.id);
		assert.deepEqual(evidence?.competencyIds, node.competencyIds);
		assert.ok(getActivityInsights({ rangeDays: 14 }).heatmapDays.some((day) => day.examSimIds?.includes(simulation.id)));
		const dashboard = getDashboardSnapshot();
		const dashboardGoal = dashboard.learningGoals.find((entry) => entry.goal.id === goal.id)?.goal;
		assert.ok(dashboardGoal);
		assert.ok(dashboardGoal.linkedExamSimIds.includes(simulation.id));
		assert.deepEqual(dashboardGoal.libraryRefs, [ref]);
	});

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
		assert.ok(fallbackResult.html.includes("Use your browser's Print"));
		assert.ok(!fallbackResult.html.includes(raw.tasks[0]!.modelSolution!));
		assert.ok(!fallbackResult.html.includes(raw.tasks[0]!.hiddenRubric![0]!.description));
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

	it("validates clarify replacements, preserves needsReview on missing PDFs, protects concurrent commit+override, and persists legacy syncSequence & unrecoverable errors", async () => {
		const {
			clarifyExamSimulationTask,
			commitExamSimulationToMemory,
			createMockExamSimulation,
			ExamSimValidationError,
			getRawExamSimulation,
			overrideExamSimulationTaskScore,
			submitAndGradeExamSimulation,
		} = await import("../src/server/exam-sim.ts");
		const { stores } = await import("../src/server/stores.ts");

		const sim = await createMockExamSimulation({
			title: "Wave 11 Integrity Check",
			subject: "Mathematics",
			durationMinutes: 30,
			templateOnly: true,
			topics: ["Series", "Integrals"],
		});
		const raw = getRawExamSimulation(sim.id)!;
		const t1 = raw.tasks[0]!;
		const t2 = raw.tasks[1]!;

		// Attach a GoodNotes record pointing to a missing attachment ID on disk
		stores.examSimStore.saveSimulation({
			...raw,
			goodNotesUpload: {
				attachmentId: "missing-pdf-id-on-disk",
				filename: "missing.pdf",
				uploadedAt: new Date().toISOString(),
				pageCount: 1,
				pages: [{ page: 1, taskIds: [t1.id], classification: "annotated_handwriting" }],
				warnings: [],
			},
		});

		const baseGrader = scriptedToolEngine([
			{
				name: "submit_exam_grading",
				arguments: {
					overallFeedback: "Initial grading.",
					taskResults: [
						{
							taskId: t1.id,
							awardedPoints: 3,
							errorSplit: { conceptual: 0, execution: 3, careless: 0, omitted: 0 },
							needsReview: false,
							criteria: (t1.hiddenRubric ?? []).map((c) => ({
								criterionId: c.id,
								awardedPoints: c.maxPoints / 2,
								status: "partial",
								feedback: "Partial.",
							})),
							summaryFeedback: "Partial credit.",
						},
						{
							taskId: t2.id,
							awardedPoints: 4,
							errorSplit: { conceptual: 0, execution: 2, careless: 0, omitted: 0 },
							needsReview: false,
							criteria: (t2.hiddenRubric ?? []).map((c) => ({
								criterionId: c.id,
								awardedPoints: c.maxPoints - 1,
								status: "partial",
								feedback: "Almost.",
							})),
							summaryFeedback: "Almost complete.",
						},
					],
				},
			},
		]);

		const graded = await submitAndGradeExamSimulation(sim.id, { engine: baseGrader });
		assert.ok(graded?.grading);
		// Missing PDF MUST force needsReview: true on Task 1
		assert.equal(graded!.grading!.taskResults.find((r) => r.taskId === t1.id)?.needsReview, true);

		// 1. Missing/invalid replacement attachmentId MUST fail with ExamSimValidationError (HTTP 400) before calling grader
		await assert.rejects(
			() =>
				clarifyExamSimulationTask(sim.id, t1.id, "Uploaded clearer photo", {
					attachmentId: "nonexistent-attachment-id",
				}),
			ExamSimValidationError,
		);

		// 2. Text-only clarification while GoodNotes PDF is missing MUST preserve needsReview: true server-side
		const optimisticRegrader = scriptedToolEngine([
			{
				name: "submit_task_regrade",
				arguments: {
					taskResult: {
						taskId: t1.id,
						awardedPoints: 5,
						errorSplit: { conceptual: 0, execution: 1, careless: 0, omitted: 0 },
						needsReview: false,
						criteria: (t1.hiddenRubric ?? []).map((c) => ({
							criterionId: c.id,
							awardedPoints: c.maxPoints,
							status: "full",
							feedback: "Looks good.",
						})),
						summaryFeedback: "Attempted clear without visual proof.",
					},
				},
			},
		]);
		const clarifiedStillMissing = await clarifyExamSimulationTask(sim.id, t1.id, "Line 2 is 3x.", {
			engine: optimisticRegrader,
		});
		assert.equal(
			clarifiedStillMissing!.grading!.taskResults.find((r) => r.taskId === t1.id)?.needsReview,
			true,
			"Server must preserve needsReview when visual PDF is still missing and no valid replacement was rendered",
		);

		// 3. Concurrent commit + manual override MUST NOT lose the override points on disk or in Learner Memory
		const [commitRes, overrideRes] = await Promise.all([
			commitExamSimulationToMemory(sim.id),
			overrideExamSimulationTaskScore(sim.id, t2.id, 6, "Full credit confirmed concurrently."),
		]);
		assert.ok(commitRes);
		assert.ok(overrideRes);
		const afterConcurrent = getRawExamSimulation(sim.id)!;
		const t2After = afterConcurrent.grading!.taskResults.find((r) => r.taskId === t2.id)!;
		assert.equal(t2After.overridePoints, 6, "Concurrent commit must never overwrite confirmed overridePoints");
		const t2EvAfter = stores.learnerStore
			.readEvidence()
			.find((e) => e.dedupeKey === `exam-sim:${sim.id}:${t2.id}`);
		assert.ok(t2EvAfter);
		const lastScore = t2EvAfter!.adjustments.at(-1)?.newAssessment?.score ?? t2EvAfter!.original.score;
		assert.equal(lastScore, 1, "Learner Memory must reflect the confirmed 6/6 override after concurrent commit");

		// 4. Legacy fallback MUST persist syncSequence so subsequent overrides are never silently superseded
		const legacySim = getRawExamSimulation(sim.id)!;
		stores.examSimStore.saveSimulation({
			...legacySim,
			grading: {
				...legacySim.grading!,
				syncSequence: undefined,
				lastSyncedSequenceByTask: undefined,
				pendingMemorySyncs: undefined,
				memorySyncPending: true,
			},
		});
		await commitExamSimulationToMemory(sim.id);
		const afterLegacy = getRawExamSimulation(sim.id)!;
		assert.ok(
			(afterLegacy.grading!.syncSequence ?? 0) >= (afterLegacy.grading!.lastSyncedSequenceByTask?.[t2.id] ?? 0),
			"Legacy fallback must persist syncSequence >= lastSyncedSequenceByTask",
		);
		const followUp = await overrideExamSimulationTaskScore(sim.id, t2.id, 5, "Post-legacy follow-up override");
		assert.ok(followUp);
		const t2EvFollowUp = stores.learnerStore
			.readEvidence()
			.find((e) => e.dedupeKey === `exam-sim:${sim.id}:${t2.id}`)!;
		assert.equal(
			t2EvFollowUp.adjustments.at(-1)?.note,
			"Post-legacy follow-up override",
			"Post-legacy override must not be dropped as superseded",
		);

		// 5. Unrecoverable legacy queue entry MUST remain visible in unrecoverableMemorySyncErrors with memorySyncPending=true
		const curForBroken = getRawExamSimulation(sim.id)!;
		stores.examSimStore.saveSimulation({
			...curForBroken,
			grading: {
				...curForBroken.grading!,
				memorySyncPending: true,
				pendingMemorySyncs: [
					{
						id: "corrupt-legacy-1",
						taskId: t2.id,
						actor: "ai_reevaluator",
						learnerNote: "Non-matching note that cannot be verified",
					} as unknown as NonNullable<NonNullable<typeof curForBroken.grading>["pendingMemorySyncs"]>[number],
				],
			},
		});
		const afterBrokenCommit = await commitExamSimulationToMemory(sim.id);
		assert.equal(afterBrokenCommit!.sim.grading!.memorySyncPending, true);
		assert.equal(afterBrokenCommit!.sim.grading!.unrecoverableMemorySyncErrors?.length, 1);

		// Re-saving Task 2 score clears the unrecoverable error cleanly!
		const resolvedBroken = await overrideExamSimulationTaskScore(sim.id, t2.id, 5.5, "Re-confirmed score");
		assert.equal(resolvedBroken!.grading!.unrecoverableMemorySyncErrors, undefined);
		assert.equal(resolvedBroken!.grading!.memorySyncPending, undefined);
	});

	it("enforces multi-page replacement completeness, atomic attachment rollback, provisional re-grade isolation, and ID-less legacy sync queue drain", async () => {
		const {
			clarifyExamSimulationTask,
			commitExamSimulationToMemory,
			createMockExamSimulation,
			getRawExamSimulation,
			submitAndGradeExamSimulation,
		} = await import("../src/server/exam-sim.ts");
		const { stores } = await import("../src/server/stores.ts");
		const { storeAttachment } = await import("../src/server/attachments.ts");

		const sim = await createMockExamSimulation({
			title: "Wave 12 Multi-Page & Isolation Check",
			subject: "Mathematics",
			durationMinutes: 30,
			templateOnly: true,
			topics: ["Eigenvalues", "Determinants"],
		});
		const raw = getRawExamSimulation(sim.id)!;
		const t1 = raw.tasks[0]!;
		const t2 = raw.tasks[1]!;

		// Attach a GoodNotes upload with TWO missing pages mapped to Task 1
		stores.examSimStore.saveSimulation({
			...raw,
			goodNotesUpload: {
				attachmentId: "missing-two-page-pdf",
				filename: "missing-2p.pdf",
				uploadedAt: new Date().toISOString(),
				pageCount: 2,
				pages: [
					{ page: 1, taskIds: [t1.id], classification: "annotated_handwriting" },
					{ page: 2, taskIds: [t1.id], classification: "annotated_handwriting" },
				],
				warnings: [],
			},
		});

		const initialGrader = scriptedToolEngine([
			{
				name: "submit_exam_grading",
				arguments: {
					overallFeedback: "Initial.",
					taskResults: [
						{
							taskId: t1.id,
							awardedPoints: 3,
							errorSplit: { conceptual: 0, execution: 3, careless: 0, omitted: 0 },
							needsReview: false,
							criteria: (t1.hiddenRubric ?? []).map((c) => ({
								criterionId: c.id,
								awardedPoints: c.maxPoints / 2,
								status: "partial",
								feedback: "Partial.",
							})),
							summaryFeedback: "Partial.",
						},
						{
							taskId: t2.id,
							awardedPoints: t2.maxPoints,
							errorSplit: { conceptual: 0, execution: 0, careless: 0, omitted: 0 },
							needsReview: false,
							criteria: (t2.hiddenRubric ?? []).map((c) => ({
								criterionId: c.id,
								awardedPoints: c.maxPoints,
								status: "full",
								feedback: "Full credit.",
							})),
							summaryFeedback: "Solved completely.",
						},
					],
				},
			},
		]);
		const graded = await submitAndGradeExamSimulation(sim.id, { engine: initialGrader });
		assert.equal(graded!.grading!.taskResults.find((r) => r.taskId === t1.id)?.needsReview, true);

		// Commit initial results -> Task 2 (100%) is stored in Learning Profile; Task 1 (needsReview) is excluded
		await commitExamSimulationToMemory(sim.id);
		const t2EvInitial = stores.learnerStore
			.readEvidence()
			.find((e) => e.dedupeKey === `exam-sim:${sim.id}:${t2.id}`);
		assert.ok(t2EvInitial, "Confirmed Task 2 must be committed to Learning Profile");
		assert.equal(t2EvInitial!.original.score, 1);
		assert.equal(
			stores.learnerStore.readEvidence().find((e) => e.dedupeKey === `exam-sim:${sim.id}:${t1.id}`),
			undefined,
			"Flagged Task 1 must not be committed yet",
		);

		// Create 3 distinct valid tiny PNG replacement attachments (distinct bytes -> distinct SHA-256 attachment IDs)
		const basePng = Buffer.from(
			"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=",
			"base64",
		);
		const imgFail = storeAttachment({
			bytes: Buffer.concat([basePng, Buffer.from("fail")]),
			filename: "fail-replace.png",
			mimeType: "image/png",
		}).ref;
		const imgPage1 = storeAttachment({
			bytes: Buffer.concat([basePng, Buffer.from("page1")]),
			filename: "page1.png",
			mimeType: "image/png",
		}).ref;
		const imgPage2 = storeAttachment({
			bytes: Buffer.concat([basePng, Buffer.from("page2")]),
			filename: "page2.png",
			mimeType: "image/png",
		}).ref;

		// 1. Atomic rollback: if grader throws during clarify with a replacement upload, attachment MUST NOT be persisted!
		const failingEngine: PiEngine = {
			model: fakeVisionModel("mock-fail"),
			level: "off",
			streamFn: () => {
				throw new Error("Simulated grader failure");
			},
		};
		await assert.rejects(
			() =>
				clarifyExamSimulationTask(sim.id, t1.id, "Trying replacement", {
					engine: failingEngine,
					attachmentId: imgFail.id,
					replaceGoodNotesPage: 1,
				}),
			/Simulated grader failure/,
		);
		const afterFail = getRawExamSimulation(sim.id)!;
		assert.equal(
			afterFail.answers[t1.id]?.attachmentIds.includes(imgFail.id) ?? false,
			false,
			"Replacement attachment must NOT persist if grading fails",
		);

		// 2. Replace ONLY Page 1 of 2 missing pages: Page 1 becomes replaced, Page 2 stays missing_file,
		//    needsReview MUST stay true, and Task 1 MUST NOT enter Learning Profile!
		const makeFullRegrader = (targetTask: typeof t1, needsReview = false, pts = targetTask.maxPoints) =>
			scriptedToolEngine([
				{
					name: "submit_task_regrade",
					arguments: {
						taskResult: {
							taskId: targetTask.id,
							awardedPoints: pts,
							errorSplit: { conceptual: 0, execution: targetTask.maxPoints - pts, careless: 0, omitted: 0 },
							...(pts > 0 ? { recognizedWork: "The solution shows the intermediate steps and the final result." } : {}),
							needsReview,
							criteria: (targetTask.hiddenRubric ?? []).map((c) => ({
								criterionId: c.id,
								awardedPoints: pts === 0 ? 0 : c.maxPoints,
								status: pts === 0 ? "missing" : "full",
								feedback: pts === 0 ? "Unclear." : "Great.",
							})),
							summaryFeedback: pts === 0 ? "Needs review." : "Looks complete.",
						},
					},
				},
			]);

		const afterPage1 = await clarifyExamSimulationTask(sim.id, t1.id, "Uploaded Page 1", {
			engine: makeFullRegrader(t1, false, t1.maxPoints),
			attachmentId: imgPage1.id,
			replaceGoodNotesPage: 1,
		});
		assert.equal(afterPage1!.grading!.gradedTaskPageStates?.[t1.id]?.[1], "replaced");
		assert.equal(afterPage1!.grading!.gradedTaskPageStates?.[t1.id]?.[2], "missing_file");
		assert.equal(
			afterPage1!.grading!.taskResults.find((r) => r.taskId === t1.id)?.needsReview,
			true,
			"Replacing 1 of 2 missing pages MUST keep needsReview: true",
		);
		assert.equal(
			stores.learnerStore.readEvidence().find((e) => e.dedupeKey === `exam-sim:${sim.id}:${t1.id}`),
			undefined,
			"Task 1 with Page 2 still missing MUST stay out of Learning Profile",
		);

		// 3. Subsequent text-only clarify MUST preserve Page 1 as "replaced" (never reverting to missing_file!)
		const afterTextOnly = await clarifyExamSimulationTask(sim.id, t1.id, "Also note my step 2", {
			engine: makeFullRegrader(t1, false, t1.maxPoints),
		});
		assert.equal(
			afterTextOnly!.grading!.gradedTaskPageStates?.[t1.id]?.[1],
			"replaced",
			"Text-only clarify must preserve previously replaced Page 1 state",
		);
		assert.equal(afterTextOnly!.grading!.gradedTaskPageStates?.[t1.id]?.[2], "missing_file");
		assert.equal(afterTextOnly!.grading!.taskResults.find((r) => r.taskId === t1.id)?.needsReview, true);

		// 4. Replacing Page 2 resolves ALL missing pages -> needsReview clears & Task 1 commits to Learning Profile!
		const afterPage2 = await clarifyExamSimulationTask(sim.id, t1.id, "Uploaded Page 2", {
			engine: makeFullRegrader(t1, false, t1.maxPoints),
			attachmentId: imgPage2.id,
			replaceGoodNotesPage: 2,
		});
		assert.equal(afterPage2!.grading!.gradedTaskPageStates?.[t1.id]?.[1], "replaced");
		assert.equal(afterPage2!.grading!.gradedTaskPageStates?.[t1.id]?.[2], "replaced");
		assert.equal(afterPage2!.grading!.taskResults.find((r) => r.taskId === t1.id)?.needsReview, false);
		assert.ok(
			stores.learnerStore.readEvidence().find((e) => e.dedupeKey === `exam-sim:${sim.id}:${t1.id}`),
			"Once all missing pages are replaced, Task 1 must sync into Learning Profile",
		);

		// 5. Post-commit provisional re-grade (needsReview: true, 0 pts) MUST NEVER overwrite confirmed 100% Learning Profile score!
		const afterProvisionalT2 = await clarifyExamSimulationTask(sim.id, t2.id, "Double check this step", {
			engine: makeFullRegrader(t2, true, 0),
		});
		assert.equal(afterProvisionalT2!.grading!.taskResults.find((r) => r.taskId === t2.id)?.needsReview, true);
		const t2EvAfterProvisional = stores.learnerStore
			.readEvidence()
			.find((e) => e.dedupeKey === `exam-sim:${sim.id}:${t2.id}`)!;
		const effectiveT2Score =
			t2EvAfterProvisional.adjustments.at(-1)?.newAssessment?.score ?? t2EvAfterProvisional.original.score;
		assert.equal(
			effectiveT2Score,
			1,
			"Provisional needsReview re-grade must NEVER overwrite confirmed 100% evidence in Learning Profile",
		);

		// 6. Legacy reconstructable pendingMemorySyncs entry WITHOUT an `id` MUST clear cleanly in ONE commit call!
		// First resolve Task 2 back to confirmed so it has a valid clarification
		await clarifyExamSimulationTask(sim.id, t2.id, "Confirmed step", {
			engine: makeFullRegrader(t2, false, t2.maxPoints),
		});
		const curForIdless = getRawExamSimulation(sim.id)!;
		stores.examSimStore.saveSimulation({
			...curForIdless,
			grading: {
				...curForIdless.grading!,
				memorySyncPending: true,
				pendingMemorySyncs: [
					{
						taskId: t2.id,
						actor: "ai_reevaluator",
						learnerNote: "Confirmed step",
					} as unknown as NonNullable<NonNullable<typeof curForIdless.grading>["pendingMemorySyncs"]>[number],
				],
			},
		});
		const afterIdlessCommit = await commitExamSimulationToMemory(sim.id);
		assert.equal(
			afterIdlessCommit!.sim.grading!.pendingMemorySyncs,
			undefined,
			"ID-less reconstructable legacy pendingMemorySyncs entry must drain cleanly on first commit",
		);
		assert.equal(afterIdlessCommit!.sim.grading!.memorySyncPending, undefined);

		// 7. Wave 13: Task with Page 1 missing_file + Page 2 unreadable (excluded_blank):
		//    replacing ONLY Page 1 MUST keep Page 2 excluded_blank, keep needsReview: true,
		//    and keep the task OUT of Learning Profile until Page 2 is replaced OR explicitly confirmed blank!
		const simBlank = await createMockExamSimulation({
			title: "Wave 13 Excluded Blank Completeness Check",
			subject: "Physics",
			durationMinutes: 30,
			templateOnly: true,
			topics: ["Kinematics", "Momentum"],
		});
		const rawBlank = getRawExamSimulation(simBlank.id)!;
		const bt1 = rawBlank.tasks[0]!;
		const bt2 = rawBlank.tasks[1]!;
		stores.examSimStore.saveSimulation({
			...rawBlank,
			goodNotesUpload: {
				attachmentId: "missing-mixed-pdf",
				filename: "mixed.pdf",
				uploadedAt: new Date().toISOString(),
				pageCount: 2,
				pages: [
					{ page: 1, taskIds: [bt1.id], classification: "annotated_handwriting" },
					{ page: 2, taskIds: [bt1.id], classification: "unreadable" },
				],
				warnings: [],
			},
		});
		const blankInitialGrader = scriptedToolEngine([
			{
				name: "submit_exam_grading",
				arguments: {
					overallFeedback: "Initial mixed check.",
					taskResults: [
						{
							taskId: bt1.id,
							awardedPoints: 3,
							errorSplit: { conceptual: 0, execution: 3, careless: 0, omitted: 0 },
							needsReview: false,
							criteria: (bt1.hiddenRubric ?? []).map((c) => ({
								criterionId: c.id,
								awardedPoints: c.maxPoints / 2,
								status: "partial",
								feedback: "Partial.",
							})),
							summaryFeedback: "Partial.",
						},
						{
							taskId: bt2.id,
							awardedPoints: bt2.maxPoints,
							errorSplit: { conceptual: 0, execution: 0, careless: 0, omitted: 0 },
							needsReview: false,
							criteria: (bt2.hiddenRubric ?? []).map((c) => ({
								criterionId: c.id,
								awardedPoints: c.maxPoints,
								status: "full",
								feedback: "Solved.",
							})),
							summaryFeedback: "Solved.",
						},
					],
				},
			},
		]);
		const blankGraded = await submitAndGradeExamSimulation(simBlank.id, { engine: blankInitialGrader });
		assert.equal(blankGraded!.grading!.taskResults.find((r) => r.taskId === bt1.id)?.needsReview, true);
		await commitExamSimulationToMemory(simBlank.id);
		assert.equal(
			stores.learnerStore.readEvidence().find((e) => e.dedupeKey === `exam-sim:${simBlank.id}:${bt1.id}`),
			undefined,
			"Flagged bt1 must not commit initially",
		);

		// Replace ONLY Page 1 -> Page 2 is STILL excluded_blank -> needsReview MUST stay true & bt1 MUST stay out of Learning Profile!
		const afterReplaceP1Only = await clarifyExamSimulationTask(simBlank.id, bt1.id, "Replaced Page 1", {
			engine: makeFullRegrader(bt1, false, bt1.maxPoints),
			attachmentId: imgPage1.id,
			replaceGoodNotesPage: 1,
		});
		assert.equal(afterReplaceP1Only!.grading!.gradedTaskPageStates?.[bt1.id]?.[1], "replaced");
		assert.equal(afterReplaceP1Only!.grading!.gradedTaskPageStates?.[bt1.id]?.[2], "excluded_blank");
		assert.equal(
			afterReplaceP1Only!.grading!.taskResults.find((r) => r.taskId === bt1.id)?.needsReview,
			true,
			"Replacing missing Page 1 while Page 2 is still excluded_blank MUST keep needsReview: true",
		);
		assert.equal(
			stores.learnerStore.readEvidence().find((e) => e.dedupeKey === `exam-sim:${simBlank.id}:${bt1.id}`),
			undefined,
			"bt1 with unresolved excluded_blank Page 2 MUST NOT enter Learning Profile",
		);

		// Explicitly confirming Page 2 as intentionally blank resolves bt1 cleanly and syncs it to Learning Profile!
		const afterConfirmBlankP2 = await clarifyExamSimulationTask(simBlank.id, bt1.id, "Page 2 intentionally blank", {
			engine: makeFullRegrader(bt1, false, bt1.maxPoints),
			confirmBlankGoodNotesPage: 2,
		});
		assert.equal(afterConfirmBlankP2!.grading!.gradedTaskPageStates?.[bt1.id]?.[1], "replaced");
		assert.equal(afterConfirmBlankP2!.grading!.gradedTaskPageStates?.[bt1.id]?.[2], "confirmed_blank");
		assert.equal(afterConfirmBlankP2!.grading!.taskResults.find((r) => r.taskId === bt1.id)?.needsReview, false);
		assert.ok(
			stores.learnerStore.readEvidence().find((e) => e.dedupeKey === `exam-sim:${simBlank.id}:${bt1.id}`),
			"Once Page 2 is explicitly confirmed blank, bt1 must commit cleanly to Learning Profile",
		);

		// 8. Shared GoodNotes page blank-confirmation MUST be scoped strictly per-task AND reject non-blank/unlinked pages!
		const { taskHasUnresolvedGoodNotesPages } = await import("../src/core/index.ts");
		const { ExamSimValidationError } = await import("../src/server/exam-sim.ts");
		const simShared = await createMockExamSimulation({
			title: "Wave 14 Shared Blank Page Isolation",
			subject: "Mathematics",
			durationMinutes: 30,
			templateOnly: true,
			topics: ["Vector Spaces", "Linear Maps"],
		});
		const rawShared = getRawExamSimulation(simShared.id)!;
		const st1 = rawShared.tasks[0]!;
		const st2 = rawShared.tasks[1]!;
		stores.examSimStore.saveSimulation({
			...rawShared,
			goodNotesUpload: {
				attachmentId: "shared-blank-pdf",
				filename: "shared-2p.pdf",
				uploadedAt: new Date().toISOString(),
				pageCount: 2,
				pages: [
					{ page: 1, taskIds: [st1.id], classification: "annotated_handwriting" },
					{ page: 2, taskIds: [st1.id, st2.id], classification: "empty" },
				],
				warnings: [],
			},
		});
		await submitAndGradeExamSimulation(simShared.id, {
			engine: scriptedToolEngine([
				{
					name: "submit_exam_grading",
					arguments: {
						overallFeedback: "Shared blank check.",
						taskResults: [
							{
								taskId: st1.id,
								awardedPoints: 4,
								errorSplit: { conceptual: 0, execution: 2, careless: 0, omitted: 0 },
								needsReview: false,
								criteria: (st1.hiddenRubric ?? []).map((c) => ({
									criterionId: c.id,
									awardedPoints: c.maxPoints / 2,
									status: "partial",
									feedback: "Partial.",
								})),
								summaryFeedback: "Partial.",
							},
							{
								taskId: st2.id,
								awardedPoints: 3,
								errorSplit: { conceptual: 0, execution: 3, careless: 0, omitted: 0 },
								needsReview: false,
								criteria: (st2.hiddenRubric ?? []).map((c) => ({
									criterionId: c.id,
									awardedPoints: c.maxPoints / 2,
									status: "partial",
									feedback: "Partial.",
								})),
								summaryFeedback: "Partial.",
							},
						],
					},
				},
			]),
		});

		// Reject confirming a non-blank page (Page 1 is annotated_handwriting) or unlinked page!
		await assert.rejects(
			() =>
				clarifyExamSimulationTask(simShared.id, st1.id, "Trying to blank a handwritten page", {
					engine: makeFullRegrader(st1, false, st1.maxPoints),
					confirmBlankGoodNotesPage: 1,
				}),
			ExamSimValidationError,
			"confirmBlankGoodNotesPage MUST reject a non-blank handwritten page",
		);
		await assert.rejects(
			() =>
				clarifyExamSimulationTask(simShared.id, st2.id, "Trying to blank an unlinked page", {
					engine: makeFullRegrader(st2, false, st2.maxPoints),
					confirmBlankGoodNotesPage: 1,
				}),
			ExamSimValidationError,
			"confirmBlankGoodNotesPage MUST reject a page not linked to the target task",
		);

		// Confirm shared Page 2 blank ONLY for st1 -> st2 MUST STILL have unresolved Page 2 and needsReview: true!
		const afterConfirmSt1Only = await clarifyExamSimulationTask(
			simShared.id,
			st1.id,
			"Page 2 blank for Task 1 only",
			{
				engine: makeFullRegrader(st1, false, st1.maxPoints),
				confirmBlankGoodNotesPage: 2,
			},
		);
		assert.equal(afterConfirmSt1Only!.grading!.gradedTaskPageStates?.[st1.id]?.[2], "confirmed_blank");
		assert.equal(
			taskHasUnresolvedGoodNotesPages(afterConfirmSt1Only!, st2.id),
			true,
			"Confirming shared Page 2 blank for Task 1 MUST NOT resolve Task 2!",
		);
		assert.equal(
			afterConfirmSt1Only!.grading!.taskResults.find((r) => r.taskId === st2.id)?.needsReview,
			true,
			"Task 2 MUST remain flagged for review until its own Page 2 status is confirmed",
		);
	});

	it("preserves GoodNotes userConfirmedBlank via draft route, honors starter taskCount, and blocks 0-ready-task commits", async () => {
		const {
			createMockExamSimulation,
			getRawExamSimulation,
			submitAndGradeExamSimulation,
			commitExamSimulationToMemory,
			ExamSimValidationError,
			storeAttachment,
			stores,
		} = await import("../src/server/index.ts");
		const draftRoute = await import("../app/api/exams/simulations/[id]/draft/route.ts");
		const commitRoute = await import("../app/api/exams/simulations/[id]/commit-memory/route.ts");

		// 1. Starter Exam honors requested taskCount (3 and 6 tasks instead of always 2)
		const starter3 = await createMockExamSimulation({
			title: "Biology Starter 3",
			subject: "Biology",
			sourceMode: "prompt",
			taskCount: 3,
			templateOnly: true,
		});
		const starter6 = await createMockExamSimulation({
			title: "Biology Starter 6",
			subject: "Biology",
			sourceMode: "prompt",
			taskCount: 6,
			templateOnly: true,
		});
		assert.equal(starter3.tasks.length, 3, "Starter exam must honor taskCount=3");
		assert.equal(starter6.tasks.length, 6, "Starter exam must honor taskCount=6");

		// 2. Pre-submission draft PUT preserves userConfirmedBlank & mutual exclusivity with userConfirmedContent
		const raw3 = getRawExamSimulation(starter3.id)!;
		const [t1, t2] = raw3.tasks;
		stores.examSimStore.saveSimulation({
			...raw3,
			goodNotesUpload: {
				attachmentId: "att_draft_blank_check",
				filename: "draft-blank.pdf",
				uploadedAt: new Date().toISOString(),
				pageCount: 2,
				pages: [
					{ page: 1, taskIds: [t1!.id], classification: "annotated_handwriting" },
					{ page: 2, taskIds: [t2!.id], classification: "empty" },
				],
				warnings: [],
			},
		});
		const putReq = new Request(`http://localhost/api/exams/simulations/${starter3.id}/draft`, {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				goodNotesAttachmentId: "att_draft_blank_check",
				goodNotesPages: [
					{ page: 1, taskIds: [t1!.id], classification: "annotated_handwriting" },
					{ page: 2, taskIds: [t2!.id], classification: "empty", userConfirmedBlank: true, userConfirmedContent: false },
				],
			}),
		});
		const putRes = await draftRoute.PUT(putReq, { params: Promise.resolve({ id: starter3.id }) });
		assert.equal(putRes.status, 200);
		const putBody = (await putRes.json()) as { simulation?: { goodNotesUpload?: { pages: Array<{ page: number; userConfirmedBlank?: boolean }> } } };
		const respPage2 = putBody.simulation?.goodNotesUpload?.pages.find((p) => p.page === 2);
		assert.equal(respPage2?.userConfirmedBlank, true, "Draft PUT response must preserve userConfirmedBlank=true");
		const persistedPage2 = getRawExamSimulation(starter3.id)?.goodNotesUpload?.pages.find((p) => p.page === 2);
		assert.equal(persistedPage2?.userConfirmedBlank, true, "Persisted simulation must keep userConfirmedBlank=true");

		// 3. Reject committing to Learning Profile when ALL tasks are flagged (0 ready tasks) — never stamp committedToMemoryAt!
		await submitAndGradeExamSimulation(starter3.id, {
			engine: scriptedToolEngine([
				{
					name: "submit_exam_grading",
					arguments: {
						overallFeedback: "All tasks require review.",
						taskResults: raw3.tasks.map((t) => ({
							taskId: t.id,
							awardedPoints: 0,
							errorSplit: { conceptual: 0, execution: 0, careless: 0, omitted: t.maxPoints },
							needsReview: true,
							needsReviewReason: "Scan unclear — review required.",
							criteria: (t.hiddenRubric ?? []).map((c) => ({
								criterionId: c.id,
								awardedPoints: 0,
								status: "missing",
								feedback: "Needs review.",
							})),
							summaryFeedback: "Needs review.",
						})),
					},
				},
			]),
		});
		await assert.rejects(
			() => commitExamSimulationToMemory(starter3.id),
			ExamSimValidationError,
			"commitExamSimulationToMemory must reject when 0 verified tasks are ready",
		);
		const commitRes = await commitRoute.POST(
			new Request(`http://localhost/api/exams/simulations/${starter3.id}/commit-memory`, { method: "POST" }),
			{ params: Promise.resolve({ id: starter3.id }) },
		);
		assert.equal(commitRes.status, 400, "commit-memory route must return 400 when 0 verified tasks are ready");
		assert.equal(
			getRawExamSimulation(starter3.id)?.grading?.committedToMemoryAt,
			undefined,
			"committedToMemoryAt must NEVER be stamped when 0 evidence entries are committed",
		);

		// 4. Shared readable page with per-task userConfirmedBlankTaskIds: [A] must record confirmed_blank for A and included ONLY for B!
		const sharedReadable = await createMockExamSimulation({
			title: "Shared Readable Per-Task Blank Check",
			subject: "Mathematics",
			sourceMode: "prompt",
			taskCount: 2,
			templateOnly: true,
		});
		const rawShared = getRawExamSimulation(sharedReadable.id)!;
		const [taskA, taskB] = rawShared.tasks;
		const samplePdfAtt = storeAttachment({
			filename: "shared-readable.pdf",
			mimeType: "application/pdf",
			bytes: makeMinimalPdfBytes(),
		});
		stores.examSimStore.saveSimulation({
			...rawShared,
			goodNotesUpload: {
				attachmentId: samplePdfAtt.ref.id,
				filename: "shared-readable.pdf",
				uploadedAt: new Date().toISOString(),
				pageCount: 1,
				pages: [{ page: 1, taskIds: [taskA!.id, taskB!.id], classification: "annotated_handwriting" }],
				warnings: [],
			},
		});
		const putSharedRes = await draftRoute.PUT(
			new Request(`http://localhost/api/exams/simulations/${sharedReadable.id}/draft`, {
				method: "PUT",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					goodNotesAttachmentId: samplePdfAtt.ref.id,
					goodNotesPages: [
						{
							page: 1,
							taskIds: [taskA!.id, taskB!.id],
							classification: "annotated_handwriting",
							userConfirmedBlankTaskIds: [taskA!.id],
						},
					],
				}),
			}),
			{ params: Promise.resolve({ id: sharedReadable.id }) },
		);
		assert.equal(putSharedRes.status, 200);
		const gradedShared = await submitAndGradeExamSimulation(sharedReadable.id, {
			engine: scriptedToolEngine([
				{
					name: "submit_exam_grading",
					arguments: {
						overallFeedback: "Checked.",
						taskResults: [taskA!, taskB!].map((t) => ({
							taskId: t.id,
							awardedPoints: t.id === taskB!.id ? t.maxPoints : 0,
							errorSplit: { conceptual: 0, execution: 0, careless: 0, omitted: t.id === taskB!.id ? 0 : t.maxPoints },
							needsReview: false,
							criteria: (t.hiddenRubric ?? []).map((c) => ({
								criterionId: c.id,
								awardedPoints: t.id === taskB!.id ? c.maxPoints : 0,
								status: t.id === taskB!.id ? "full" : "missing",
								feedback: "Checked.",
							})),
							summaryFeedback: "Checked.",
						})),
					},
				},
			]),
		});
		assert.equal(
			gradedShared!.grading!.gradedTaskPageStates?.[taskA!.id]?.[1],
			"confirmed_blank",
			"Task A confirmed blank on shared readable Page 1 must be recorded as confirmed_blank, never included",
		);
		assert.equal(
			gradedShared!.grading!.gradedTaskPageStates?.[taskB!.id]?.[1],
			"included",
			"Task B on shared readable Page 1 must remain included",
		);
	});
});
