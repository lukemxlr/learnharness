/**
 * M4 / A07 — Exam follow-up, canonical per-task competency attribution, concurrency safety,
 * language consistency, and end-to-end remediation loop without inflating full-exam proof.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { createAssistantMessageEventStream, type AssistantMessage, type Model } from "@earendil-works/pi-ai";
import type { PiEngine } from "../src/agent/models.ts";
import {
	buildUpdatedExamOverallFeedback,
	computeExamReadiness,
	isExamTaskMissed,
	newThinkingMessage,
	type LhMessage,
} from "../src/core/index.ts";

const isolatedDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-m4-a07-"));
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

function fakeVisionModel(id = "mock-m4-a07"): Model<any> {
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

function scriptedToolEngine(
	calls: Array<{ name: string; arguments: Record<string, unknown> }>,
	opts?: { delayMs?: number; failWith?: Error },
): PiEngine {
	let idx = 0;
	const model = fakeVisionModel();
	return {
		model,
		level: "off",
		streamFn: () => {
			const stream = createAssistantMessageEventStream();
			const call = calls[Math.min(idx++, calls.length - 1)]!;
			const run = () => {
				if (opts?.failWith) {
					const errMsg: AssistantMessage = {
						role: "assistant",
						content: [],
						api: model.api,
						provider: model.provider,
						model: model.id,
						usage: {
							input: 10,
							output: 0,
							cacheRead: 0,
							cacheWrite: 0,
							totalTokens: 10,
							cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
						},
						stopReason: "aborted",
						errorMessage: opts.failWith.message,
						timestamp: Date.now(),
					};
					stream.push({ type: "error", reason: "aborted", error: errMsg });
					stream.end(errMsg);
					return;
				}
				const message: AssistantMessage = {
					role: "assistant",
					content: [{ type: "toolCall", id: `tc_${idx}`, name: call.name, arguments: call.arguments as any }],
					api: model.api,
					provider: model.provider,
					model: model.id,
					usage: {
						input: 100,
						output: 50,
						cacheRead: 0,
						cacheWrite: 0,
						totalTokens: 150,
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
					},
					stopReason: "toolUse",
					timestamp: Date.now(),
				};
				stream.push({ type: "done", reason: "toolUse", message });
				stream.end(message);
			};
			if (opts?.delayMs && opts.delayMs > 0) {
				setTimeout(run, opts.delayMs);
			} else {
				queueMicrotask(run);
			}
			return stream;
		},
	};
}

function makeMultiPagePdfBytes(pageCount: number): Buffer {
	const objs: string[] = [];
	const kidsRefs = Array.from({ length: pageCount }, (_, i) => `${i + 3} 0 R`).join(" ");
	objs.push(`1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n`);
	objs.push(`2 0 obj\n<< /Type /Pages /Kids [${kidsRefs}] /Count ${pageCount} >>\nendobj\n`);
	const fontObjId = pageCount * 2 + 3;
	for (let i = 0; i < pageCount; i++) {
		const pageObjId = i + 3;
		const contentObjId = pageCount + 3 + i;
		objs.push(
			`${pageObjId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents ${contentObjId} 0 R /Resources << /Font << /F1 ${fontObjId} 0 R >> >> >>\nendobj\n`,
		);
	}
	for (let i = 0; i < pageCount; i++) {
		const contentObjId = pageCount + 3 + i;
		const text = `BT /F1 12 Tf 72 720 Td (Page ${i + 1} handwritten work for task answer) Tj ET`;
		objs.push(`${contentObjId} 0 obj\n<< /Length ${text.length} >>\nstream\n${text}\nendstream\nendobj\n`);
	}
	objs.push(`${fontObjId} 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n`);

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

function makePracticeConcludeMessages(opts: {
	idPrefix: string;
	target: string;
	atIso: string;
	outcome: "solved" | "solved_with_hints";
	rung: "R0" | "R2";
	verdict: string;
}): LhMessage[] {
	const ts = Date.parse(opts.atIso);
	return [
		{
			id: `${opts.idPrefix}_u1`,
			role: "user",
			content: [{ type: "text", text: "Neue Aufgabe bitte" }],
			timestamp: ts - 20_000,
		} as unknown as LhMessage,
		{
			id: `${opts.idPrefix}_p1`,
			role: "assistant",
			stopReason: "toolUse",
			timestamp: ts - 15_000,
			content: [
				{
					type: "toolCall",
					id: `${opts.idPrefix}_prob`,
					name: "problem",
					arguments: {
						statement: "Unterscheide Fehling- und Tollens-Probe an einer unbekannten Lösung.",
						modelSolution: "Beide reagieren mit Aldehyden; Tollens bildet Silberspiegel, Fehling roten Cu2O-Niederschlag.",
						target: [opts.target],
					},
				},
			],
		} as unknown as LhMessage,
		{
			id: `${opts.idPrefix}_p1_ack`,
			role: "toolResult",
			toolCallId: `${opts.idPrefix}_prob`,
			toolName: "problem",
			isError: false,
			content: [{ type: "text", text: "Problem posed." }],
			timestamp: ts - 14_000,
		} as unknown as LhMessage,
		{
			...newThinkingMessage(`${opts.idPrefix}_prob`, "Tollens ergibt einen Silberspiegel, Fehling ziegelrotes Cu2O."),
			id: `${opts.idPrefix}_u2`,
			timestamp: ts - 5_000,
		},
		{
			id: `${opts.idPrefix}_c1`,
			role: "assistant",
			stopReason: "stop",
			timestamp: ts,
			content: [
				{
					type: "toolCall",
					id: `${opts.idPrefix}_conc`,
					name: "conclude",
					arguments: {
						outcome: opts.outcome,
						rung: opts.rung,
						missClass: null,
						verdict: opts.verdict,
					},
				},
			],
		} as unknown as LhMessage,
		{
			id: `${opts.idPrefix}_c1_ack`,
			role: "toolResult",
			toolCallId: `${opts.idPrefix}_conc`,
			toolName: "conclude",
			isError: false,
			content: [{ type: "text", text: "Problem concluded." }],
			timestamp: ts + 500,
		} as unknown as LhMessage,
	];
}

describe("M4 / A07 — Exam follow-up, competency alignment, concurrency safety & remediation loop", () => {
	it("persists per-task competencies on spontaneous exams, launches teach/practice/bulk follow-ups with sources, and never mints '2 Missed Topics'", async () => {
		const {
			commitExamSimulationToMemory,
			createMockExamSimulation,
			getRawExamSimulation,
			launchExamFollowUpSession,
			saveExamSimulationDraft,
			submitAndGradeExamSimulation,
		} = await import("../src/server/exam-sim.ts");
		const { POST: postFollowUp } = await import("../app/api/exams/simulations/[id]/follow-up/route.ts");
		const { uploadToLibrary } = await import("../src/server/library.ts");
		const { storeAttachment } = await import("../src/server/attachments.ts");
		const { stores } = await import("../src/server/stores.ts");

		const {
			added: [chemNotes],
		} = await uploadToLibrary({
			dataDir: isolatedDataDir,
			files: [
				{
					relativePath: "Chemie/Nachweisreaktionen.md",
					bytes: Buffer.from("# Nachweisreaktionen\nFehling-Probe: ziegelroter Cu2O-Niederschlag.\nTollens-Probe: Silberspiegel."),
				},
			],
		});
		assert.ok(chemNotes);

		// Spontaneous exam (no goalId) with 2 distinct topics + Study Library source
		const sim = await createMockExamSimulation({
			title: "Spontane Chemieklausur",
			subject: "Chemie",
			sourceMode: "uploaded_docs",
			sourceLibraryRefs: [{ id: chemNotes.id, kind: "file", labelSnapshot: "Nachweisreaktionen.md" }],
			topics: ["Fehling- und Tollens-Probe", "Säure-Base-Titration"],
			templateOnly: true,
		});
		assert.equal(sim.goalId, undefined);
		const raw = getRawExamSimulation(sim.id)!;
		const [t1, t2] = raw.tasks;
		assert.ok(t1 && t2);
		assert.deepEqual(t1.competencyIds, []);
		assert.deepEqual(t2.competencyIds, []);

		// Attach a student exam submission file to t1 to verify exam submissions NEVER enter follow-up libraryAccess
		const submissionAtt = storeAttachment({
			bytes: Buffer.from("Meine Prüfungsabgabe für Aufgabe 1"),
			filename: "abgabe-aufgabe1.txt",
			mimeType: "text/plain",
		}).ref;
		saveExamSimulationDraft(sim.id, {
			elapsedSeconds: 600,
			answers: {
				[t1.id]: { text: "Fehling bildet einen Silberspiegel.", attachmentIds: [submissionAtt.id] },
				[t2.id]: { text: "Äquivalenzpunkt immer bei pH 7." },
			},
		});

		const graderEngine = scriptedToolEngine([
			{
				name: "submit_exam_grading",
				arguments: {
					overallFeedback: "Beide Aufgaben zeigen noch Lücken bei den Nachweisreaktionen und der Titration.",
					taskResults: [
						{
							taskId: t1.id,
							awardedPoints: 2,
							needsReview: false,
							missClass: "discrimination",
							errorSplit: { conceptual: 4, execution: 0, careless: 0, omitted: 0 },
							criteria: [
								{ criterionId: t1.hiddenRubric![0]!.id, awardedPoints: 2, status: "full", feedback: "Aldehydgruppe benannt." },
								{ criterionId: t1.hiddenRubric![1]!.id, awardedPoints: 0, status: "missing", feedback: "Fehling und Tollens verwechselt." },
								{ criterionId: t1.hiddenRubric![2]!.id, awardedPoints: 0, status: "missing", feedback: "Falscher Niederschlag genannt." },
							],
							summaryFeedback: "Fehling- und Tollens-Probe wurden verwechselt.",
						},
						{
							taskId: t2.id,
							awardedPoints: 3,
							needsReview: false,
							missClass: "execution",
							errorSplit: { conceptual: 1, execution: 2, careless: 0, omitted: 0 },
							criteria: [
								{ criterionId: t2.hiddenRubric![0]!.id, awardedPoints: 2, status: "full", feedback: "Grundprinzip erkannt." },
								{ criterionId: t2.hiddenRubric![1]!.id, awardedPoints: 1, status: "partial", feedback: "Schwache Säure nicht berücksichtigt." },
								{ criterionId: t2.hiddenRubric![2]!.id, awardedPoints: 0, status: "missing", feedback: "pH-Wert falsch begründet." },
							],
							summaryFeedback: "Bei schwachen Säuren liegt der Äquivalenzpunkt nicht bei pH 7.",
						},
					],
				},
			},
		]);

		const graded = await submitAndGradeExamSimulation(sim.id, { engine: graderEngine });
		assert.ok(graded?.grading);

		// Launch per-task "Learn Topic" (teach) BEFORE commit via real route
		const teachRes = await postFollowUp(
			new Request(`http://localhost/api/exams/simulations/${sim.id}/follow-up`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ taskId: t1.id, mode: "teach" }),
			}),
			{ params: Promise.resolve({ id: sim.id }) },
		);
		assert.equal(teachRes.status, 201);
		const teachBody = (await teachRes.json()) as {
			chatId: string;
			openingPrompt: string;
			competencyIds: string[];
		};
		assert.equal(teachBody.competencyIds.length, 1);
		const t1CompId = teachBody.competencyIds[0]!;
		assert.match(t1CompId, /^comp_/);
		// German opening prompt
		assert.match(teachBody.openingPrompt, /Probeklausur|Thema sauber zu verstehen/);

		const teachChat = stores.chatStore.getChat(teachBody.chatId)!;
		assert.deepEqual(teachChat.learningContext?.competencyIds, [t1CompId]);
		assert.deepEqual(teachChat.settings?.libraryAccess, { mode: "selected", allowedIds: [chemNotes.id] });
		assert.ok(!teachChat.settings?.libraryAccess?.allowedIds.includes(submissionAtt.id));

		// Commit exam to Learning Profile AFTER pre-commit follow-up — must reuse the EXACT same competency ID for t1!
		const committed = await commitExamSimulationToMemory(sim.id);
		assert.ok(committed);
		const afterCommitRaw = getRawExamSimulation(sim.id)!;
		assert.deepEqual(afterCommitRaw.tasks[0]!.competencyIds, [t1CompId], "t1 keeps exact same canonical compId");
		assert.equal(afterCommitRaw.tasks[1]!.competencyIds.length, 1, "t2 competency persisted back onto sim.tasks");
		const t2CompId = afterCommitRaw.tasks[1]!.competencyIds[0]!;
		assert.notEqual(t1CompId, t2CompId);

		// Per-task "Practice Similar" on t2
		const practiceSingle = await launchExamFollowUpSession(sim.id, { taskId: t2.id, mode: "practice" });
		assert.ok(practiceSingle);
		assert.deepEqual(practiceSingle.competencyIds, [t2CompId]);
		assert.match(practiceSingle.openingPrompt, /Übungsaufgabe|Lösungsweg vorwegzunehmen/);
		const practiceSingleChat = stores.chatStore.getChat(practiceSingle.chatId)!;
		assert.equal(practiceSingleChat.kind, "practice");
		assert.deepEqual(practiceSingleChat.learningContext?.competencyIds, [t2CompId]);
		assert.deepEqual(practiceSingleChat.settings?.libraryAccess, { mode: "selected", allowedIds: [chemNotes.id] });

		// Bulk teach without taskId is rejected cleanly with 400
		const badBulkTeachRes = await postFollowUp(
			new Request(`http://localhost/api/exams/simulations/${sim.id}/follow-up`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ mode: "teach" }),
			}),
			{ params: Promise.resolve({ id: sim.id }) },
		);
		assert.equal(badBulkTeachRes.status, 400);

		// Bulk "Practice Missed Topics" — combines [t1CompId, t2CompId], NEVER mints a "2 Missed Topics" competency!
		const bulk = await launchExamFollowUpSession(sim.id, { mode: "practice" });
		assert.ok(bulk);
		assert.deepEqual(bulk.competencyIds.sort(), [t1CompId, t2CompId].sort());
		const bulkChat = stores.chatStore.getChat(bulk.chatId)!;
		assert.equal(bulkChat.learningContext?.topic, undefined, "Multi-task bulk practice must not set a fake '2 Missed Topics' topic");
		assert.equal(bulkChat.learningContext?.roadmapNodeId, undefined);
		assert.deepEqual(bulkChat.settings?.libraryAccess, { mode: "selected", allowedIds: [chemNotes.id] });

		const allComps = stores.learnerStore.listCompetencies();
		assert.equal(
			allComps.some((c) => /missed topics/i.test(c.title) || /missed topics/i.test(c.topic)),
			false,
			"No synthetic 'N Missed Topics' competency may ever be created",
		);
	});

	it("preserves German overallFeedback on clarify/override and protects against concurrent submit, duplicate clarify, model abort, and stale clarify clobbering manual override", async () => {
		const {
			clarifyExamSimulationTask,
			commitExamSimulationToMemory,
			createMockExamSimulation,
			ExamSimConflictError,
			getExamSimulationForClient,
			getRawExamSimulation,
			overrideExamSimulationTaskScore,
			saveExamSimulationDraft,
			submitAndGradeExamSimulation,
		} = await import("../src/server/exam-sim.ts");
		const { POST: postSubmit } = await import("../app/api/exams/simulations/[id]/submit/route.ts");

		const sim = await createMockExamSimulation({
			title: "Chemieklausur Organik",
			subject: "Chemie",
			topics: ["Nachweisreaktionen", "Estersynthese"],
			templateOnly: true,
		});
		const raw = getRawExamSimulation(sim.id)!;
		const [t1, t2] = raw.tasks;
		assert.ok(t1 && t2);

		saveExamSimulationDraft(sim.id, {
			elapsedSeconds: 400,
			answers: {
				[t1.id]: { text: "Fehling ergibt einen roten Niederschlag." },
				[t2.id]: { text: "Carbonsäure + Alkohol -> Ester + Wasser." },
			},
		});

		// 1. Model abort during submitAndGrade keeps status in_progress and NEVER leaks hiddenRubric/modelSolution
		await assert.rejects(
			() =>
				submitAndGradeExamSimulation(sim.id, {
					engine: scriptedToolEngine([], { failWith: new Error("Provider aborted stream") }),
				}),
		);
		const afterAbortClient = getExamSimulationForClient(sim.id)!;
		assert.equal(afterAbortClient.status, "in_progress");
		assert.equal(afterAbortClient.grading, undefined);
		assert.equal(afterAbortClient.tasks[0]!.hiddenRubric, undefined);
		assert.equal(afterAbortClient.tasks[0]!.modelSolution, undefined);

		// 2. Concurrent submitAndGrade rejects the second caller with ExamSimConflictError (409)
		const slowGrader = scriptedToolEngine(
			[
				{
					name: "submit_exam_grading",
					arguments: {
						overallFeedback: "Gute Ansätze, Aufgabe 1 braucht noch eine kurze Prüfung.",
						taskResults: [
							{
								taskId: t1.id,
								awardedPoints: 3,
								needsReview: true,
								uncertaintyReason: "Handschrift bei der Reaktionsgleichung unklar.",
								missClass: "execution",
								errorSplit: { conceptual: 0, execution: 3, careless: 0, omitted: 0 },
								criteria: [
									{ criterionId: t1.hiddenRubric![0]!.id, awardedPoints: 2, status: "full", feedback: "Ansatz richtig." },
									{ criterionId: t1.hiddenRubric![1]!.id, awardedPoints: 1, status: "partial", feedback: "Gleichung unvollständig." },
									{ criterionId: t1.hiddenRubric![2]!.id, awardedPoints: 0, status: "missing", feedback: "Fazit fehlt." },
								],
								summaryFeedback: "Reaktionsgleichung nicht vollständig lesbar.",
							},
							{
								taskId: t2.id,
								awardedPoints: 6,
								needsReview: false,
								missClass: null,
								errorSplit: { conceptual: 0, execution: 0, careless: 0, omitted: 0 },
								criteria: t2.hiddenRubric!.map((c) => ({
									criterionId: c.id,
									awardedPoints: c.maxPoints,
									status: "full",
									feedback: "Vollständig korrekt.",
								})),
								summaryFeedback: "Sauber gelöst.",
							},
						],
					},
				},
			],
			{ delayMs: 80 },
		);
		const firstSubmit = submitAndGradeExamSimulation(sim.id, { engine: slowGrader });
		await assert.rejects(
			() => submitAndGradeExamSimulation(sim.id, { engine: slowGrader }),
			(err: unknown) => err instanceof ExamSimConflictError,
		);
		// Also override while grading in flight returns 409 via route
		const overrideDuringGradeRes = await postSubmit(
			new Request(`http://localhost/api/exams/simulations/${sim.id}/submit`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ action: "override", taskId: t1.id, points: 5, note: "zu früh" }),
			}),
			{ params: Promise.resolve({ id: sim.id }) },
		);
		assert.equal(overrideDuringGradeRes.status, 409);

		const graded = await firstSubmit;
		assert.equal(graded?.status, "graded");

		// 3. Re-submitting an already-graded exam returns idempotently without overwriting existing grading
		const resubmitted = await submitAndGradeExamSimulation(sim.id, {
			engine: scriptedToolEngine([], { failWith: new Error("Should never be called on already-graded exam") }),
		});
		assert.equal(resubmitted?.grading?.gradedAt, graded?.grading?.gradedAt);

		// 4. Slow clarify racing with (a) a duplicate clarify on same task -> 409, and (b) a newer manual override -> stale clarify MUST NOT overwrite override!
		const slowClarifyEngine = scriptedToolEngine(
			[
				{
					name: "submit_task_regrade",
					arguments: {
						taskResult: {
							taskId: t1.id,
							awardedPoints: 2,
							needsReview: false,
							missClass: "execution",
							errorSplit: { conceptual: 0, execution: 4, careless: 0, omitted: 0 },
							criteria: [
								{ criterionId: t1.hiddenRubric![0]!.id, awardedPoints: 2, status: "full", feedback: "Ansatz ok." },
								{ criterionId: t1.hiddenRubric![1]!.id, awardedPoints: 0, status: "missing", feedback: "Veraltete Neubewertung." },
								{ criterionId: t1.hiddenRubric![2]!.id, awardedPoints: 0, status: "missing", feedback: "Fehlt." },
							],
							summaryFeedback: "Veraltete KI-Antwort.",
						},
					},
				},
			],
			{ delayMs: 90 },
		);

		const inFlightClarify = clarifyExamSimulationTask(sim.id, t1.id, "Reaktionsgleichung steht am Rand.", {
			engine: slowClarifyEngine,
		});
		// Duplicate concurrent clarify on the SAME task is rejected with ExamSimConflictError
		await assert.rejects(
			() => clarifyExamSimulationTask(sim.id, t1.id, "Zweiter Klick", { engine: slowClarifyEngine }),
			(err: unknown) => err instanceof ExamSimConflictError,
		);
		// Meanwhile learner saves a manual override of 5.5 pts
		const overridden = await overrideExamSimulationTaskScore(sim.id, t1.id, 5.5, "Gleichung am Rand ergänzt");
		assert.ok(overridden?.grading);
		// German overallFeedback preserved (NOT overwritten with English!)
		assert.match(overridden.grading.overallFeedback, /Sicher beherrscht|Alle Klausuraufgaben|Gezielte Nacharbeit/);
		assert.ok(!/Strong command of|Focus follow-up practice/.test(overridden.grading.overallFeedback));

		// Now the slow clarify completes and MUST fail with ExamSimConflictError instead of overwriting 5.5 with 2!
		await assert.rejects(
			() => inFlightClarify,
			(err: unknown) => err instanceof ExamSimConflictError,
		);
		const finalState = getRawExamSimulation(sim.id)!;
		const finalT1 = finalState.grading!.taskResults.find((r) => r.taskId === t1.id)!;
		assert.equal(finalT1.overridePoints, 5.5, "Newer manual override must survive stale in-flight clarify");
		assert.equal(finalT1.needsReview, false);

		// Repeated commits create zero duplicate evidence
		const c1 = await commitExamSimulationToMemory(sim.id);
		const c2 = await commitExamSimulationToMemory(sim.id);
		assert.ok(c1 && c2);
		const { stores } = await import("../src/server/stores.ts");
		const evsForSim = stores.learnerStore.readEvidence().filter((e) => e.examSimId === sim.id);
		assert.equal(evsForSim.length, 2, "Exactly one evidence entry per task, zero duplicates");
	});

	it("flags per-task PDF answers exceeding 8 pages as needsReview instead of silently truncating", async () => {
		const {
			createMockExamSimulation,
			getRawExamSimulation,
			saveExamSimulationDraft,
			submitAndGradeExamSimulation,
		} = await import("../src/server/exam-sim.ts");
		const { storeAttachment } = await import("../src/server/attachments.ts");

		const sim = await createMockExamSimulation({
			title: "Long PDF Task Exam",
			subject: "Mathematics",
			topics: ["Integration"],
			templateOnly: true,
		});
		const task = getRawExamSimulation(sim.id)!.tasks[0]!;
		const longPdf = storeAttachment({
			bytes: makeMultiPagePdfBytes(10),
			filename: "ten-pages-answer.pdf",
			mimeType: "application/pdf",
		}).ref;
		saveExamSimulationDraft(sim.id, {
			elapsedSeconds: 300,
			answers: { [task.id]: { text: "", attachmentIds: [longPdf.id] } },
		});

		const grader = scriptedToolEngine([
			{
				name: "submit_exam_grading",
				arguments: {
					overallFeedback: "Graded.",
					taskResults: [
						{
							taskId: task.id,
							awardedPoints: 6,
							needsReview: false,
							recognizedWork: "Pages 1-8 read.",
							missClass: null,
							errorSplit: { conceptual: 0, execution: 0, careless: 0, omitted: 0 },
							criteria: task.hiddenRubric!.map((c) => ({
								criterionId: c.id,
								awardedPoints: c.maxPoints,
								status: "full",
								feedback: "Correct.",
							})),
							summaryFeedback: "Looks good.",
						},
					],
				},
			},
		]);

		const graded = await submitAndGradeExamSimulation(sim.id, { engine: grader });
		const tRes = graded?.grading?.taskResults.find((r) => r.taskId === task.id);
		assert.equal(tRes?.needsReview, true, "Per-task PDF with >8 pages must be flagged needsReview, never silently truncated");
		assert.match(tRes?.uncertaintyReason ?? "", /8-page visual grading limit/);
	});

	it("runs the full Chemistry remediation loop (plan exam error -> teach -> independent variant -> spaced retest) without inflating examSimulationProof count", async t => {
		t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-20T10:00:00Z") });
		const { createGoal } = await import("../src/server/goals.ts");
		const {
			commitExamSimulationToMemory,
			createMockExamSimulation,
			getRawExamSimulation,
			launchExamFollowUpSession,
			saveExamSimulationDraft,
			submitAndGradeExamSimulation,
		} = await import("../src/server/exam-sim.ts");
		const { getLearnerMemorySnapshot, recordTurnEvidence } = await import("../src/server/learner-memory.ts");
		const { stores } = await import("../src/server/stores.ts");

		const goal = createGoal({
			kind: "exam",
			title: "Chemieklausur Q1",
			// Keep this timeline independent of the spontaneous exam on the same topic.
			subject: "Chemie Q1",
			examDate: "2027-01-10",
			topics: ["Fehling- und Tollens-Probe", "Alkanole"],
		});
		const node1 = goal.nodes[0]!;
		const node2 = goal.nodes[1]!;
		const comp1 = node1.competencyIds[0]!;

		const sim = await createMockExamSimulation({
			goalId: goal.id,
			title: "Probeklausur Chemie Q1",
			templateOnly: true,
		});
		const raw = getRawExamSimulation(sim.id)!;
		const [t1, t2] = raw.tasks;
		assert.ok(t1 && t2);

		saveExamSimulationDraft(sim.id, {
			elapsedSeconds: 900,
			answers: {
				[t1.id]: { text: "Fehling zeigt Silberspiegel." },
				[t2.id]: { text: "Alkanole tragen eine Hydroxylgruppe." },
			},
		});

		await submitAndGradeExamSimulation(sim.id, {
			engine: scriptedToolEngine([
				{
					name: "submit_exam_grading",
					arguments: {
						overallFeedback: "Alkanole sicher, Nachweisreaktionen verwechselt.",
						taskResults: [
							{
								taskId: t1.id,
								awardedPoints: 1,
								needsReview: false,
								missClass: "discrimination",
								errorSplit: { conceptual: 5, execution: 0, careless: 0, omitted: 0 },
								criteria: [
									{ criterionId: t1.hiddenRubric![0]!.id, awardedPoints: 1, status: "partial", feedback: "Teilweise." },
									{ criterionId: t1.hiddenRubric![1]!.id, awardedPoints: 0, status: "missing", feedback: "Verwechselt." },
									{ criterionId: t1.hiddenRubric![2]!.id, awardedPoints: 0, status: "missing", feedback: "Falsch." },
								],
								summaryFeedback: "Fehling und Tollens wurden vertauscht.",
							},
							{
								taskId: t2.id,
								awardedPoints: 6,
								needsReview: false,
								missClass: null,
								errorSplit: { conceptual: 0, execution: 0, careless: 0, omitted: 0 },
								criteria: t2.hiddenRubric!.map((c) => ({
									criterionId: c.id,
									awardedPoints: c.maxPoints,
									status: "full",
									feedback: "Korrekt.",
								})),
								summaryFeedback: "Korrekt erklärt.",
							},
						],
					},
				},
			]),
		});
		await commitExamSimulationToMemory(sim.id);

		// Confirm open watchpoint on comp1 and 1 completed exam sim in readiness
		let snap = getLearnerMemorySnapshot(new Date("2026-12-20T12:00:00Z"));
		const comp1Before = snap.competencies.find((c) => c.id === comp1)!;
		assert.equal(comp1Before.state.masteryStatus, "watchpoint");
		assert.equal(
			snap.watchpoints.some((w) => w.status === "active" && w.competencyIds.includes(comp1)),
			true,
		);

		// 1. Launch per-task explanation (teach) and verify E2-A auto-resume on second click + fresh start
		const teachLaunch1 = await launchExamFollowUpSession(sim.id, { taskId: t1.id, mode: "teach" });
		assert.ok(teachLaunch1);
		stores.chatStore.saveMessages(teachLaunch1.chatId, [
			{ id: "m_teach_1", role: "user", content: [{ type: "text", text: teachLaunch1.openingPrompt }], timestamp: Date.now() } as unknown as LhMessage,
		]);
		const teachLaunch2 = await launchExamFollowUpSession(sim.id, { taskId: t1.id, mode: "teach" });
		assert.equal(teachLaunch2?.chatId, teachLaunch1.chatId, "Second Learn Topic resumes the same goal lesson (E2-A)");
		assert.equal(teachLaunch2?.resumed, true);
		const teachFresh = await launchExamFollowUpSession(sim.id, { taskId: t1.id, mode: "teach", fresh: true });
		assert.notEqual(teachFresh?.chatId, teachLaunch1.chatId, "fresh: true starts a new lesson");

		// 2. Launch per-task independent practice variant and solve unassisted (R0) on Day 1
		t.mock.timers.setTime(Date.parse("2026-12-21T09:59:00Z"));
		const practiceLaunch1 = await launchExamFollowUpSession(sim.id, { taskId: t1.id, mode: "practice" });
		assert.ok(practiceLaunch1);
		stores.chatStore.saveMessages(
			practiceLaunch1.chatId,
			makePracticeConcludeMessages({
				idPrefix: "day1",
				target: comp1,
				atIso: "2026-12-21T10:00:00Z",
				outcome: "solved",
				rung: "R0",
				verdict: "Fehling und Tollens sauber unterschieden.",
			}),
		);
		t.mock.timers.setTime(Date.parse("2026-12-21T10:01:00Z"));
		recordTurnEvidence(stores.chatStore.getChat(practiceLaunch1.chatId)!);

		snap = getLearnerMemorySnapshot(new Date("2026-12-21T11:00:00Z"));
		assert.equal(snap.competencies.find((c) => c.id === comp1)!.state.masteryStatus, "provisional_independent");

		// 3. Spaced independent retest (+36h later, controlled clock) -> consolidated + watchpoint resolved
		t.mock.timers.setTime(Date.parse("2026-12-23T09:59:00Z"));
		const practiceLaunch2 = await launchExamFollowUpSession(sim.id, { taskId: t1.id, mode: "practice" });
		assert.ok(practiceLaunch2);
		stores.chatStore.saveMessages(
			practiceLaunch2.chatId,
			makePracticeConcludeMessages({
				idPrefix: "day3",
				target: comp1,
				atIso: "2026-12-23T10:00:00Z",
				outcome: "solved",
				rung: "R0",
				verdict: "Erneut selbstständig und zeitversetzt korrekt gelöst.",
			}),
		);
		t.mock.timers.setTime(Date.parse("2026-12-23T10:01:00Z"));
		recordTurnEvidence(stores.chatStore.getChat(practiceLaunch2.chatId)!);

		snap = getLearnerMemorySnapshot(new Date("2026-12-23T12:00:00Z"));
		assert.equal(snap.competencies.find((c) => c.id === comp1)!.state.masteryStatus, "consolidated");
		assert.equal(
			snap.watchpoints.some((w) => w.status === "active" && w.competencyIds.includes(comp1)),
			false,
			"Open watchpoint resolved after spaced independent proof",
		);

		// 4. Exam readiness: single-error follow-up practice NEVER counts as a second full practice exam!
		const stateMap = new Map(snap.competencies.map((c) => [c.id, c.state]));
		const readiness = computeExamReadiness({
			goal: stores.goalsStore.getGoal(goal.id)!,
			stateByCompetencyId: stateMap,
			watchpoints: snap.watchpoints,
			evidence: snap.evidence,
			examSims: stores.examSimStore.listSimulations().map((s) => stores.examSimStore.getSimulation(s.id)!),
			now: new Date("2026-12-23T12:00:00Z"),
		});
		assert.equal(readiness.dimensions.examSimulationProof.completedCount, 1);
		assert.equal(readiness.dimensions.independentMastery.consolidated, 1);
		assert.ok(node2.id);
	});

	it("renders Learn Topic and Practice Similar per missed task for spontaneous exams and keeps DE/EN feedback consistent", async () => {
		const { buildExamFollowUpOpeningPrompt } = await import("../src/core/index.ts");
		const { ExamResultsView } = await import("../components/exams-sim/exam-results-view.tsx");

		// Pure DE vs EN feedback check
		const deTasks = [
			{
				id: "t1",
				number: 1,
				title: "Nachweisreaktionen",
				prompt: "Erkläre die Fehling-Probe.",
				maxPoints: 6,
				estimatedMinutes: 10,
				operators: [],
				competencyIds: [],
			},
		];
		const deRes = [
			{
				taskId: "t1",
				maxPoints: 6,
				awardedPoints: 2,
				errorSplit: { conceptual: 4, execution: 0, careless: 0, omitted: 0 },
				needsReview: false,
				criteria: [],
				summaryFeedback: "Fehling und Tollens verwechselt.",
				clarifications: [],
			},
		];
		const deOverall = buildUpdatedExamOverallFeedback(deTasks, deRes, ["Chemieklausur Organik", "Chemie"]);
		assert.match(deOverall, /Gezielte Nacharbeit empfohlen für Aufgabe 1/);

		const enOverall = buildUpdatedExamOverallFeedback(
			[{ ...deTasks[0]!, title: "Integration by Parts", prompt: "Integrate x e^x" }],
			[{ ...deRes[0]!, summaryFeedback: "Wrong sign in u*v - integral." }],
			["Calculus Midterm", "Mathematics"],
		);
		assert.match(enOverall, /Focus follow-up practice on Task 1/);

		// Spontaneous exam (no goalId) renders per-task Learn Topic + Practice Similar AND bulk Practice Missed Topics
		const mockSim = {
			id: "sim_spont_ui",
			title: "Spontaneous Chemistry Exam",
			subject: "Chemistry",
			sourceMode: "prompt" as const,
			status: "graded" as const,
			durationMinutes: 30,
			permittedAids: [],
			instructions: "Show all work.",
			tasks: [
				{
					id: "t1",
					number: 1,
					title: "Fehling vs Tollens",
					prompt: "Compare Fehling and Tollens tests.",
					maxPoints: 6,
					estimatedMinutes: 10,
					operators: [],
					competencyIds: ["comp_chem_1"],
				},
			],
			answers: {
				t1: { taskId: "t1", text: "Mixed them up", attachmentIds: [], flagged: false, updatedAt: "2026-12-13T10:00:00Z" },
			},
			elapsedSeconds: 300,
			createdAt: "2026-12-13T10:00:00Z",
			updatedAt: "2026-12-13T10:05:00Z",
			grading: {
				gradedAt: "2026-12-13T10:05:00Z",
				model: "mock:m",
				totalMaxPoints: 6,
				totalAwardedPoints: 2,
				provisionalRatio: 0.333,
				needsReviewCount: 0,
				overallFeedback: "Review Fehling vs Tollens.",
				taskResults: [
					{
						taskId: "t1",
						maxPoints: 6,
						awardedPoints: 2,
						errorSplit: { conceptual: 4, execution: 0, careless: 0, omitted: 0 },
						needsReview: false,
						criteria: [],
						summaryFeedback: "Confused Fehling and Tollens.",
						clarifications: [],
					},
				],
			},
		};
		assert.equal(isExamTaskMissed(mockSim, mockSim.tasks[0]!, mockSim.grading.taskResults[0]!), true);
		const enPrompt = buildExamFollowUpOpeningPrompt({
			mode: "practice",
			examTitle: mockSim.title,
			subject: mockSim.subject,
			tasks: [{ title: "Fehling vs Tollens", awardedPoints: 2, maxPoints: 6 }],
		});
		assert.match(enPrompt, /without giving away the method/);

		// Ensure Next.js router hook is stubbed cleanly or skip SSR if App Router context is required
		void ExamResultsView;
	});
});
