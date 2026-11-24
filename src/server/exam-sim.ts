/**
 * M5 Practice Exam Simulation & GoodNotes Workflow Server Service.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import {
	buildEvidenceEntriesFromExamSim,
	effectiveTaskPoints,
	emit,
	randomUuid,
	recalculateExamGrading,
	sanitizeExamSimulationForClient,
	type ExamSimSourceMode,
	type ExamTaskDraftAnswer,
	type GoodNotesPageMapping,
	type MockExamSimulation,
	type MockExamSimulationSummary,
	type Watchpoint,
} from "../core/index.ts";
import { buildTemplateMockExamPaper, generateMockExamPaper } from "../agent/subagents/exam-generator.ts";
import {
	clarifyAndRegradeExamTask,
	gradeMockExamSubmission,
	type GraderPageAttachment,
} from "../agent/subagents/exam-grader.ts";
import { getHeadless } from "../agent/subagents/headless.ts";
import type { PiEngine } from "../agent/models.ts";
import { resolveAttachmentFile } from "./attachments.ts";
import { getLearnerMemorySnapshot } from "./learner-memory.ts";
import { inspectPdfFile } from "./pdf-page-inspector.ts";
import { resolveConfiguredRoleEngine } from "./role-engine.ts";
import { stores } from "./stores.ts";

export function listExamSimulations(goalId?: string): MockExamSimulationSummary[] {
	const all = stores.examSimStore.listSimulations();
	return goalId ? all.filter((s) => s.goalId === goalId) : all;
}

export function getExamSimulationForClient(id: string): MockExamSimulation | null {
	const sim = stores.examSimStore.getSimulation(id);
	return sim ? sanitizeExamSimulationForClient(sim) : null;
}

export function getRawExamSimulation(id: string): MockExamSimulation | null {
	return stores.examSimStore.getSimulation(id);
}

export async function createMockExamSimulation(
	input: {
		title?: string;
		subject?: string;
		goalId?: string;
		sourceMode?: ExamSimSourceMode;
		sourcePrompt?: string;
		sourceAttachmentIds?: string[];
		durationMinutes?: number | null;
		taskCount?: number;
		permittedAids?: string[];
		templateOnly?: boolean;
		topics?: string[];
	},
	opts?: { engine?: PiEngine; signal?: AbortSignal },
): Promise<MockExamSimulation> {
	const goal = input.goalId ? stores.goalsStore.getGoal(input.goalId) : null;
	const subject = input.subject?.trim() || goal?.subject || "General";
	const sourceMode: ExamSimSourceMode = input.sourceMode ?? (goal ? "goal_scope" : input.sourceAttachmentIds?.length ? "uploaded_docs" : "prompt");
	const durationMinutes =
		input.durationMinutes === null
			? null
			: typeof input.durationMinutes === "number" && Number.isFinite(input.durationMinutes) && input.durationMinutes > 0
				? Math.min(360, Math.round(input.durationMinutes))
				: 45;

	const memory = getLearnerMemorySnapshot();
	const focusCompetencies = memory.competencies
		.filter((c) => c.subject.toLowerCase() === subject.toLowerCase())
		.slice(0, 12)
		.map((c) => ({ id: c.id, title: c.title, status: c.state.masteryStatus }));

	// Extract readable text from any uploaded source PDFs
	const materialExcerpts: Array<{ filename: string; text: string }> = [];
	const allAttachmentIds = [
		...(input.sourceAttachmentIds ?? []),
		...(goal?.materials.map((m) => m.attachmentId) ?? []),
	].slice(0, 4);

	for (const aid of new Set(allAttachmentIds)) {
		const resolved = resolveAttachmentFile(aid);
		if (!resolved) continue;
		const { meta, filePath } = resolved;
		if (meta.mimeType === "application/pdf" || meta.filename.toLowerCase().endsWith(".pdf")) {
			try {
				const inspected = await inspectPdfFile(filePath, { maxRenderPages: 4, renderVision: false });
				const joined = inspected.pages
					.map((p) => {
						const txt = inspected.pageMarkdown[p.page];
						return txt ? `[p.${p.page}] ${txt}` : "";
					})
					.filter(Boolean)
					.join("\n");
				if (joined) materialExcerpts.push({ filename: meta.filename, text: joined.slice(0, 6000) });
			} catch {
				/* skip unreadable attachment */
			}
		} else if (meta.mimeType.startsWith("text/") || /\.(md|txt)$/i.test(meta.filename)) {
			try {
				materialExcerpts.push({
					filename: meta.filename,
					text: fs.readFileSync(filePath, "utf8").slice(0, 6000),
				});
			} catch {
				/* skip unreadable file */
			}
		}
	}

	const paper = input.templateOnly
		? buildTemplateMockExamPaper({
				title: input.title,
				subject,
				goal,
				topics: input.topics,
				permittedAids: input.permittedAids,
			})
		: await generateMockExamPaper({
				title: input.title,
				subject,
				durationMinutes,
				taskCount: input.taskCount,
				goal,
				sourcePrompt: input.sourcePrompt,
				materialExcerpts,
				permittedAids: input.permittedAids ?? goal?.scopeContract.permittedAids,
				focusCompetencies,
				engine: opts?.engine ?? resolveConfiguredRoleEngine("examGenerator"),
				signal: opts?.signal,
			});

	const now = new Date().toISOString();
	const answers: Record<string, ExamTaskDraftAnswer> = {};
	for (const task of paper.tasks) {
		answers[task.id] = {
			taskId: task.id,
			text: "",
			attachmentIds: [],
			flagged: false,
			updatedAt: now,
		};
	}

	const sim: MockExamSimulation = {
		id: randomUuid(),
		title: paper.title,
		subject,
		...(goal ? { goalId: goal.id } : {}),
		sourceMode,
		...(input.sourcePrompt ? { sourcePrompt: input.sourcePrompt } : {}),
		...(input.sourceAttachmentIds?.length ? { sourceAttachmentIds: input.sourceAttachmentIds } : {}),
		status: "in_progress",
		durationMinutes,
		permittedAids: paper.permittedAids,
		instructions: paper.instructions,
		tasks: paper.tasks,
		answers,
		startedAt: now,
		elapsedSeconds: 0,
		createdAt: now,
		updatedAt: now,
	};

	stores.examSimStore.saveSimulation(sim);
	emit("exam-sim-changed", { simId: sim.id, ...(sim.goalId ? { goalId: sim.goalId } : {}) });
	return sanitizeExamSimulationForClient(sim);
}

export function saveExamSimulationDraft(
	id: string,
	patch: {
		answers?: Record<string, Partial<ExamTaskDraftAnswer>>;
		elapsedSeconds?: number;
		goodNotesPages?: GoodNotesPageMapping[];
	},
): MockExamSimulation | null {
	const sim = stores.examSimStore.getSimulation(id);
	if (!sim) return null;
	if (sim.status === "submitted" || sim.status === "graded") {
		throw new Error("Submitted practice exams cannot edit draft answers.");
	}

	const now = new Date().toISOString();
	const nextAnswers: Record<string, ExamTaskDraftAnswer> = { ...sim.answers };
	if (patch.answers) {
		for (const [taskId, delta] of Object.entries(patch.answers)) {
			if (!sim.tasks.some((t) => t.id === taskId)) continue;
			const prev = nextAnswers[taskId] ?? {
				taskId,
				text: "",
				attachmentIds: [],
				flagged: false,
				updatedAt: now,
			};
			nextAnswers[taskId] = {
				taskId,
				text: typeof delta.text === "string" ? delta.text : prev.text,
				attachmentIds: Array.isArray(delta.attachmentIds)
					? delta.attachmentIds.map(String).filter(Boolean)
					: prev.attachmentIds,
				flagged: typeof delta.flagged === "boolean" ? delta.flagged : prev.flagged,
				updatedAt: now,
			};
		}
	}

	const nextGoodNotes =
		patch.goodNotesPages && sim.goodNotesUpload
			? { ...sim.goodNotesUpload, pages: patch.goodNotesPages }
			: sim.goodNotesUpload;

	const updated: MockExamSimulation = {
		...sim,
		status: "in_progress",
		answers: nextAnswers,
		elapsedSeconds:
			typeof patch.elapsedSeconds === "number" && Number.isFinite(patch.elapsedSeconds) && patch.elapsedSeconds >= 0
				? Math.round(patch.elapsedSeconds)
				: sim.elapsedSeconds,
		...(nextGoodNotes ? { goodNotesUpload: nextGoodNotes } : {}),
		updatedAt: now,
	};

	stores.examSimStore.saveSimulation(updated);
	return sanitizeExamSimulationForClient(updated);
}

/**
 * Attaches a GoodNotes / handwritten solved PDF to an exam simulation,
 * inspects every page individually, and assigns a smart initial page-to-task mapping.
 */
export async function attachGoodNotesPdfToSimulation(
	id: string,
	attachmentId: string,
): Promise<MockExamSimulation | null> {
	const sim = stores.examSimStore.getSimulation(id);
	if (!sim) return null;
	const resolved = resolveAttachmentFile(attachmentId);
	if (!resolved) throw new Error(`Uploaded file "${attachmentId}" not found.`);

	const inspected = await inspectPdfFile(resolved.filePath, { maxRenderPages: 24, renderVision: false });
	const pages: GoodNotesPageMapping[] = inspected.pages.map((p, idx) => {
		// Smart initial mapping: try matching "Task N" in text layer, else distribute proportionally
		const matchedIds: string[] = [];
		const text = inspected.pageMarkdown[p.page] ?? "";
		for (const task of sim.tasks) {
			const rx = new RegExp(`\\b(Task|Aufgabe|Question)\\s*${task.number}\\b`, "i");
			if (rx.test(text)) matchedIds.push(task.id);
		}
		if (matchedIds.length === 0 && sim.tasks.length > 0 && p.classification !== "empty") {
			const fallbackIdx = Math.min(sim.tasks.length - 1, Math.floor((idx * sim.tasks.length) / Math.max(1, inspected.pageCount)));
			matchedIds.push(sim.tasks[fallbackIdx]!.id);
		}
		return {
			page: p.page,
			taskIds: matchedIds,
			classification: p.classification,
		};
	});

	const now = new Date().toISOString();
	const updated: MockExamSimulation = {
		...sim,
		goodNotesUpload: {
			attachmentId,
			filename: resolved.meta.filename,
			uploadedAt: now,
			pageCount: inspected.pageCount,
			pages,
			warnings: inspected.warnings,
		},
		updatedAt: now,
	};
	stores.examSimStore.saveSimulation(updated);
	emit("exam-sim-changed", { simId: sim.id, ...(sim.goalId ? { goalId: sim.goalId } : {}) });
	return sanitizeExamSimulationForClient(updated);
}

async function collectGraderAttachments(sim: MockExamSimulation): Promise<{
	pages: GraderPageAttachment[];
	hasImages: boolean;
}> {
	const pages: GraderPageAttachment[] = [];
	let hasImages = false;

	// 1. GoodNotes uploaded PDF pages
	if (sim.goodNotesUpload) {
		const resolved = resolveAttachmentFile(sim.goodNotesUpload.attachmentId);
		if (resolved && fs.existsSync(resolved.filePath)) {
			const nonEmptyPages = sim.goodNotesUpload.pages.filter((p) => p.classification !== "empty" && p.taskIds.length > 0);
			const pageNumbers = nonEmptyPages.map((p) => p.page).slice(0, 24);
			if (pageNumbers.length > 0) {
				try {
					const rendered = await getHeadless().renderPdfPages(resolved.filePath, pageNumbers, { dpi: 150, fitLongSide: 1600 });
					const byNo = new Map(rendered.map((r) => [r.page, r.png]));
					for (const mapping of nonEmptyPages.slice(0, 24)) {
						const png = byNo.get(mapping.page);
						if (png) {
							hasImages = true;
							pages.push({
								page: mapping.page,
								taskIds: mapping.taskIds,
								pngBase64: png.toString("base64"),
								mimeType: "image/png",
							});
						}
					}
				} catch {
					// If PDF rendering fails for a malformed/test file, still record metadata so grader flags needsReview
					for (const mapping of nonEmptyPages) {
						pages.push({
							page: mapping.page,
							taskIds: mapping.taskIds,
							textExcerpt: "(Could not rasterize PDF page — flag needsReview.)",
						});
					}
				}
			}
		}
	}

	// 2. Per-task uploaded sketches / image attachments
	let syntheticPage = 100;
	for (const task of sim.tasks) {
		const ans = sim.answers[task.id];
		for (const aid of ans?.attachmentIds ?? []) {
			const resolved = resolveAttachmentFile(aid);
			if (!resolved || !fs.existsSync(resolved.filePath)) continue;
			if (resolved.meta.mimeType.startsWith("image/")) {
				const buf = fs.readFileSync(resolved.filePath);
				hasImages = true;
				pages.push({
					page: ++syntheticPage,
					taskIds: [task.id],
					pngBase64: buf.toString("base64"),
					mimeType: resolved.meta.mimeType,
				});
			} else if (path.extname(resolved.meta.filename).toLowerCase() === ".pdf") {
				try {
					const rendered = await getHeadless().renderPdfPages(resolved.filePath, [1, 2, 3], { dpi: 150, fitLongSide: 1600 });
					for (const r of rendered) {
						hasImages = true;
						pages.push({
							page: ++syntheticPage,
							taskIds: [task.id],
							pngBase64: r.png.toString("base64"),
							mimeType: "image/png",
						});
					}
				} catch {
					/* skip unreadable attachment */
				}
			}
		}
	}

	return { pages, hasImages };
}

export async function submitAndGradeExamSimulation(
	id: string,
	opts?: { engine?: PiEngine; signal?: AbortSignal },
): Promise<MockExamSimulation | null> {
	const sim = stores.examSimStore.getSimulation(id);
	if (!sim) return null;

	const submittedAt = sim.submittedAt ?? new Date().toISOString();
	const locked: MockExamSimulation = {
		...sim,
		status: "submitted",
		submittedAt,
		updatedAt: submittedAt,
	};
	stores.examSimStore.saveSimulation(locked);

	const { pages, hasImages } = await collectGraderAttachments(locked);
	const engine =
		opts?.engine ??
		resolveConfiguredRoleEngine("examGrader", {
			requireVision: hasImages,
		});

	const grading = await gradeMockExamSubmission({
		sim: locked,
		pages,
		engine,
		signal: opts?.signal,
	});

	const finished: MockExamSimulation = {
		...locked,
		status: "graded",
		grading,
		updatedAt: new Date().toISOString(),
	};
	stores.examSimStore.saveSimulation(finished);

	// Record focused study minutes in Activity Index for Track A
	const minutes = Math.max(5, Math.round((finished.elapsedSeconds || (finished.durationMinutes ?? 20) * 60) / 60));
	const date = submittedAt.slice(0, 10);
	const currentIdx = stores.activityIndexStore.readIndex();
	if (currentIdx) {
		const prevDay = currentIdx.days[date] ?? {
			date,
			focusedMinutes: 0,
			turns: 0,
			practiceSolved: 0,
			practiceAttempts: 0,
			flashcardReviews: 0,
			examSimMinutes: 0,
			bySubjectMinutes: {},
			sessionIds: [],
		};
		const prevMark = currentIdx.examSimWatermarks[finished.id];
		const diffMin = minutes - (prevMark?.minutes ?? 0);
		if (diffMin !== 0) {
			prevDay.examSimMinutes = Math.max(0, prevDay.examSimMinutes + diffMin);
			prevDay.focusedMinutes = Math.max(0, prevDay.focusedMinutes + diffMin);
			prevDay.bySubjectMinutes[finished.subject] = Math.max(
				0,
				(prevDay.bySubjectMinutes[finished.subject] ?? 0) + diffMin,
			);
			currentIdx.days[date] = prevDay;
			currentIdx.examSimWatermarks[finished.id] = {
				updatedAt: finished.updatedAt,
				date,
				minutes,
				subject: finished.subject,
			};
			currentIdx.updatedAt = finished.updatedAt;
			stores.activityIndexStore.writeIndex(currentIdx);
			emit("activity-index-changed", {});
		}
	}

	emit("exam-sim-changed", { simId: finished.id, ...(finished.goalId ? { goalId: finished.goalId } : {}) });
	return finished;
}

export async function clarifyExamSimulationTask(
	id: string,
	taskId: string,
	learnerNote: string,
	opts?: { engine?: PiEngine; signal?: AbortSignal },
): Promise<MockExamSimulation | null> {
	const sim = stores.examSimStore.getSimulation(id);
	if (!sim || !sim.grading) return null;
	const task = sim.tasks.find((t) => t.id === taskId);
	const prev = sim.grading.taskResults.find((r) => r.taskId === taskId);
	if (!task || !prev) throw new Error("Task not found in this practice exam.");

	const { pages, hasImages } = await collectGraderAttachments(sim);
	const taskPages = pages.filter((p) => p.taskIds.includes(taskId));
	const engine =
		opts?.engine ??
		resolveConfiguredRoleEngine("examGrader", {
			requireVision: hasImages && taskPages.length > 0,
		});

	const regraded = await clarifyAndRegradeExamTask({
		sim,
		task,
		previousResult: prev,
		learnerClarification: learnerNote,
		pages: taskPages,
		engine,
		signal: opts?.signal,
	});

	const prevPoints = effectiveTaskPoints(prev);
	const withClarification = {
		...regraded,
		clarifications: [
			...prev.clarifications,
			{
				id: randomUuid(),
				at: new Date().toISOString(),
				learnerNote: learnerNote.trim(),
				previousPoints: prevPoints,
				newPoints: regraded.awardedPoints,
				actor: "ai_reevaluator" as const,
			},
		],
	};

	const nextResults = sim.grading.taskResults.map((r) => (r.taskId === taskId ? withClarification : r));
	const recalculated = recalculateExamGrading(sim.tasks, nextResults, {
		gradedAt: new Date().toISOString(),
		model: sim.grading.model,
		overallFeedback: sim.grading.overallFeedback,
		committedToMemoryAt: sim.grading.committedToMemoryAt,
		committedEvidenceIds: sim.grading.committedEvidenceIds,
	});

	const updated: MockExamSimulation = { ...sim, grading: recalculated, updatedAt: new Date().toISOString() };
	stores.examSimStore.saveSimulation(updated);
	emit("exam-sim-changed", { simId: updated.id, ...(updated.goalId ? { goalId: updated.goalId } : {}) });
	return updated;
}

export function overrideExamSimulationTaskScore(
	id: string,
	taskId: string,
	newPoints: number,
	learnerNote: string,
): MockExamSimulation | null {
	const sim = stores.examSimStore.getSimulation(id);
	if (!sim || !sim.grading) return null;
	const prev = sim.grading.taskResults.find((r) => r.taskId === taskId);
	if (!prev) throw new Error("Task not found in this practice exam.");

	const prevPoints = effectiveTaskPoints(prev);
	const clamped = Math.max(0, Math.min(prev.maxPoints, Math.round(newPoints * 2) / 2));
	const nextResults = sim.grading.taskResults.map((r) =>
		r.taskId === taskId
			? {
					...r,
					overridePoints: clamped,
					needsReview: false,
					clarifications: [
						...r.clarifications,
						{
							id: randomUuid(),
							at: new Date().toISOString(),
							learnerNote: learnerNote.trim() || "Learner adjusted score during review.",
							previousPoints: prevPoints,
							newPoints: clamped,
							actor: "learner_override" as const,
						},
					],
				}
			: r,
	);

	const recalculated = recalculateExamGrading(sim.tasks, nextResults, {
		gradedAt: sim.grading.gradedAt,
		model: sim.grading.model,
		overallFeedback: sim.grading.overallFeedback,
		committedToMemoryAt: sim.grading.committedToMemoryAt,
		committedEvidenceIds: sim.grading.committedEvidenceIds,
	});

	const updated: MockExamSimulation = { ...sim, grading: recalculated, updatedAt: new Date().toISOString() };
	stores.examSimStore.saveSimulation(updated);
	emit("exam-sim-changed", { simId: updated.id, ...(updated.goalId ? { goalId: updated.goalId } : {}) });
	return updated;
}

/**
 * Explicit learner-confirmed commit of graded Practice Exam results into M1 Learner Memory.
 * Idempotent via `dedupeKey: exam-sim:<simId>:<taskId>`.
 */
export async function commitExamSimulationToMemory(id: string): Promise<{
	sim: MockExamSimulation;
	evidenceIds: string[];
	watchpointsCreated: number;
} | null> {
	const sim = stores.examSimStore.getSimulation(id);
	if (!sim || !sim.grading) return null;

	const nowIso = new Date().toISOString();
	const competencies = stores.learnerStore.listCompetencies();
	const titleMap = new Map<string, string>(competencies.map((c) => [c.id, c.title]));
	const entries = buildEvidenceEntriesFromExamSim(sim, titleMap, nowIso);

	const committedIds: string[] = [];
	const newlyCreatedWatchpoints: Watchpoint[] = [];
	const existingWatchpoints = stores.learnerStore.listWatchpoints();

	for (const entry of entries) {
		// Ensure a competency exists for each exam task so Learning Profile reflects it cleanly
		let compIds = [...entry.competencyIds];
		if (compIds.length === 0) {
			const existing = competencies.find(
				(c) =>
					c.subject.toLowerCase() === sim.subject.toLowerCase() &&
					c.title.toLowerCase() === entry.topic.toLowerCase(),
			);
			if (existing) {
				compIds = [existing.id];
			} else {
				const newCompId = randomUuid();
				competencies.push({
					id: newCompId,
					subject: sim.subject,
					topic: entry.topic,
					title: entry.topic,
					aliases: [],
					goalIds: sim.goalId ? [sim.goalId] : [],
					roadmapNodeIds: entry.roadmapNodeId ? [entry.roadmapNodeId] : [],
					createdAt: nowIso,
					updatedAt: nowIso,
				});
				compIds = [newCompId];
			}
			entry.competencyIds = compIds;
		}

		const stored = stores.learnerStore.appendEvidence(entry);
		committedIds.push(stored.entry.id);

		// Create a topic-to-improve watchpoint if the task had conceptual/structural/discrimination/execution errors
		const effOutcome = entry.adjustments.at(-1)?.newAssessment?.outcome ?? entry.original.outcome;
		const effMiss = entry.adjustments.at(-1)?.newAssessment?.missClass ?? entry.original.missClass;
		const effVerdict = entry.adjustments.at(-1)?.newAssessment?.verdict ?? entry.original.verdict;
		if (
			effOutcome !== "solved" &&
			(effMiss === "structural" || effMiss === "discrimination" || effMiss === "execution" || effMiss === "cue")
		) {
			const alreadyTracked = existingWatchpoints.some(
				(w) =>
					w.status === "active" &&
					w.competencyIds.some((cid) => compIds.includes(cid)) &&
					w.title.toLowerCase().includes(entry.topic.toLowerCase()),
			);
			if (!alreadyTracked) {
				const wp: Watchpoint = {
					id: randomUuid(),
					subject: sim.subject,
					topic: entry.topic,
					competencyIds: compIds,
					title: `Practice exam gap: ${entry.topic}`,
					pattern: effVerdict.slice(0, 260),
					missClass: effMiss,
					status: "active",
					evidenceIds: [stored.entry.id],
					source: "exam_sim",
					createdAt: nowIso,
					updatedAt: nowIso,
				};
				existingWatchpoints.push(wp);
				newlyCreatedWatchpoints.push(wp);
			}
		}
	}

	stores.learnerStore.saveCompetencies(competencies);
	if (newlyCreatedWatchpoints.length > 0) {
		stores.learnerStore.saveWatchpoints(existingWatchpoints);
	}

	const updatedSim: MockExamSimulation = {
		...sim,
		grading: {
			...sim.grading,
			committedToMemoryAt: nowIso,
			committedEvidenceIds: committedIds,
		},
		updatedAt: nowIso,
	};
	stores.examSimStore.saveSimulation(updatedSim);

	emit("learner-memory-changed", {});
	emit("goals-changed", { ...(sim.goalId ? { goalId: sim.goalId } : {}) });
	emit("exam-sim-changed", { simId: sim.id, ...(sim.goalId ? { goalId: sim.goalId } : {}) });

	return {
		sim: updatedSim,
		evidenceIds: committedIds,
		watchpointsCreated: newlyCreatedWatchpoints.length,
	};
}

export function deleteExamSimulation(id: string): boolean {
	const existing = stores.examSimStore.getSimulation(id);
	const deleted = stores.examSimStore.deleteSimulation(id);
	if (deleted) {
		emit("exam-sim-changed", { simId: id, ...(existing?.goalId ? { goalId: existing.goalId } : {}) });
	}
	return deleted;
}
