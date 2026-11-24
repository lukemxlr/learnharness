/**
 * M3 Guided Study Plan Builder / Scope Architect Subagent (Zone-2 agent layer).
 *
 * Two concise stages:
 * 1. Optional clarifying Q&A (max 1–2 structured rounds) when uploaded syllabus/notes leave scope ambiguous.
 * 2. Generates a source-anchored, editable Scope Contract + acyclic Roadmap DAG (`modules[]` & `nodes[]`).
 */

import { Type } from "typebox";
import type {
	ArchitectQuestion,
	LearningGoal,
	RoadmapModule,
	RoadmapNode,
	ScopeContract,
} from "../../core/contracts/goals.ts";
import { sanitizeRoadmapNodes } from "../../core/goals/dag.ts";
import type { CompetencyRecord } from "../../core/contracts/learner.ts";
import type { PiEngine } from "../models.ts";
import { runSubmitAgent } from "./submit-agent.ts";

export interface ArchitectQuestionStepResult {
	readyToGenerate: boolean;
	rationale: string;
	questions: ArchitectQuestion[];
}

export interface GeneratedStudyPlan {
	scopeContract: ScopeContract;
	modules: RoadmapModule[];
	nodes: RoadmapNode[];
}

const questionsStepSchema = Type.Object({
	readyToGenerate: Type.Boolean({
		description: "True if the syllabus and user prompt already give enough detail to build the study plan without asking more questions.",
	}),
	rationale: Type.String({ description: "Short student-friendly summary of what was understood from the materials." }),
	questions: Type.Array(
		Type.Object({
			id: Type.String(),
			prompt: Type.String({ description: "Clear, practical question for the student (e.g., excluded chapters, permitted calculator/formula sheet, focus areas)." }),
			options: Type.Optional(Type.Array(Type.String())),
			multiSelect: Type.Optional(Type.Boolean()),
			allowFreeText: Type.Optional(Type.Boolean()),
		}),
		{ maxItems: 4 },
	),
});

const roadmapPlanSchema = Type.Object({
	scopeContract: Type.Object({
		summary: Type.String(),
		includedTopics: Type.Array(Type.String()),
		excludedTopics: Type.Optional(Type.Array(Type.String())),
		permittedAids: Type.Optional(Type.Array(Type.String())),
		examFormat: Type.Optional(Type.String()),
		durationMinutes: Type.Optional(Type.Number()),
		gradingNotes: Type.Optional(Type.String()),
		sourceAnchors: Type.Optional(
			Type.Array(
				Type.Object({
					topic: Type.String(),
					filename: Type.Optional(Type.String()),
					pages: Type.Optional(Type.String()),
				}),
			),
		),
	}),
	modules: Type.Array(
		Type.Object({
			id: Type.String(),
			title: Type.String(),
			description: Type.Optional(Type.String()),
			order: Type.Number(),
		}),
		{ minItems: 1 },
	),
	nodes: Type.Array(
		Type.Object({
			id: Type.String(),
			moduleId: Type.String(),
			title: Type.String(),
			description: Type.String(),
			operators: Type.Optional(Type.Array(Type.String())),
			prerequisites: Type.Optional(Type.Array(Type.String())),
			optional: Type.Optional(Type.Boolean()),
			integrativeCheckpoint: Type.Optional(Type.Boolean()),
			estimatedMinutes: Type.Optional(Type.Number()),
			sourceRef: Type.Optional(Type.String()),
		}),
		{ minItems: 1 },
	),
});

export interface ArchitectMaterialImage {
	label: string;
	data: string;
	mimeType: string;
}

export async function proposeArchitectQuestions(params: {
	engine: PiEngine;
	goal: LearningGoal;
	materialsText: string;
	materialImages?: ArchitectMaterialImage[];
	existingCompetencies: readonly CompetencyRecord[];
	signal?: AbortSignal;
}): Promise<ArchitectQuestionStepResult> {
	const alreadyAskedRounds = params.goal.architectRounds.length;
	if (alreadyAskedRounds >= 2) {
		return {
			readyToGenerate: true,
			rationale: "You have answered the setup questions — ready to create your study plan.",
			questions: [],
		};
	}

	const supportsVision = params.engine.model.input?.includes("image") ?? false;
	const usableImages = supportsVision ? (params.materialImages ?? []).slice(0, 10) : [];

	const prompt = JSON.stringify(
		{
			goal: {
				kind: params.goal.kind,
				title: params.goal.title,
				subject: params.goal.subject,
				description: params.goal.description,
				examDate: params.goal.examDate,
			},
			previousRounds: params.goal.architectRounds,
			knownTopicsFromMemory: params.existingCompetencies
				.filter((c) => !c.archived && !c.mergedIntoId && c.subject.toLowerCase() === params.goal.subject.toLowerCase())
				.slice(0, 20)
				.map((c) => c.title),
			materialsExcerpt: params.materialsText.slice(0, 12000),
			...(usableImages.length > 0
				? { attachedMaterialImagesCount: usableImages.length }
				: params.materialImages && params.materialImages.length > 0
					? { visualMaterialsNote: "Scanned syllabus pages/images were uploaded, but the selected model does not accept image inputs." }
					: {}),
		},
		null,
		2,
	);

	return runSubmitAgent<ArchitectQuestionStepResult>({
		role: "scopeArchitect",
		toolName: "submit_clarifying_questions",
		toolDescription: "Submit 0-4 short clarifying questions before building the study plan.",
		parameters: questionsStepSchema,
		fill: (raw) => ({
			readyToGenerate: Boolean(raw.readyToGenerate) || !Array.isArray(raw.questions) || raw.questions.length === 0,
			rationale: String(raw.rationale ?? "").trim() || "Reviewed your goal and study materials.",
			questions: Array.isArray(raw.questions)
				? raw.questions.slice(0, 4).map((q: ArchitectQuestion, i: number) => ({
						id: q.id || `q_${i + 1}`,
						prompt: String(q.prompt ?? "").trim(),
						...(Array.isArray(q.options) && q.options.length > 0 ? { options: q.options } : {}),
						...(q.multiSelect ? { multiSelect: true } : {}),
						allowFreeText: q.allowFreeText ?? true,
					}))
				: [],
		}),
		systemPrompt:
			"You help students set up a clear, practical study plan for an exam or learning goal. Ask at most 3–4 short, high-value questions ONLY about genuinely unclear scope items (e.g. excluded chapters, allowed aids like formula sheets/calculators, or priority topics). Use plain, friendly English. If everything is already clear, set readyToGenerate=true with empty questions.",
		prompt: `Inspect the student's goal and materials (including any attached scanned pages or images) and call submit_clarifying_questions:\n\n${prompt}`,
		images: usableImages,
		engine: params.engine,
		signal: params.signal,
		maxTurns: 3,
		onStep: () => {},
		neverSubmitted: "Study plan assistant did not submit clarifying questions.",
	});
}

export async function generateStudyPlan(params: {
	engine: PiEngine;
	goal: LearningGoal;
	materialsText: string;
	materialImages?: ArchitectMaterialImage[];
	existingCompetencies: readonly CompetencyRecord[];
	signal?: AbortSignal;
}): Promise<GeneratedStudyPlan> {
	const supportsVision = params.engine.model.input?.includes("image") ?? false;
	const usableImages = supportsVision ? (params.materialImages ?? []).slice(0, 10) : [];

	const prompt = JSON.stringify(
		{
			goal: {
				kind: params.goal.kind,
				title: params.goal.title,
				subject: params.goal.subject,
				description: params.goal.description,
				examDate: params.goal.examDate,
			},
			clarifyingAnswers: params.goal.architectRounds,
			existingScope: params.goal.scopeContract,
			knownTopicsFromMemory: params.existingCompetencies
				.filter((c) => !c.archived && !c.mergedIntoId && c.subject.toLowerCase() === params.goal.subject.toLowerCase())
				.slice(0, 30)
				.map((c) => ({ id: c.id, topic: c.topic, title: c.title })),
			materialsExcerpt: params.materialsText.slice(0, 18000),
			...(usableImages.length > 0
				? { attachedMaterialImagesCount: usableImages.length }
				: params.materialImages && params.materialImages.length > 0
					? { visualMaterialsNote: "Scanned syllabus pages/images were uploaded, but the selected model does not accept image inputs." }
					: {}),
		},
		null,
		2,
	);

	return runSubmitAgent<GeneratedStudyPlan>({
		role: "scopeArchitect",
		toolName: "submit_study_plan",
		toolDescription: "Submit the structured scope summary and acyclic study roadmap.",
		parameters: roadmapPlanSchema,
		fill: (raw) => {
			const modules: RoadmapModule[] = (Array.isArray(raw.modules) ? raw.modules : []).map(
				(m: RoadmapModule, idx: number) => ({
					id: String(m.id || `mod_${idx + 1}`),
					title: String(m.title || `Module ${idx + 1}`).trim(),
					...(m.description ? { description: String(m.description).trim() } : {}),
					order: typeof m.order === "number" ? m.order : idx + 1,
				}),
			);
			const moduleIds = new Set(modules.map((m) => m.id));
			const fallbackModuleId = modules[0]?.id ?? "mod_1";
			const rawNodes: RoadmapNode[] = (Array.isArray(raw.nodes) ? raw.nodes : []).map(
				(n: RoadmapNode, idx: number) => ({
					id: String(n.id || `node_${idx + 1}`),
					moduleId: moduleIds.has(n.moduleId) ? n.moduleId : fallbackModuleId,
					title: String(n.title || `Topic ${idx + 1}`).trim(),
					description: String(n.description || "").trim(),
					operators: Array.isArray(n.operators) ? n.operators.map(String) : ["understand", "apply"],
					prerequisites: Array.isArray(n.prerequisites) ? n.prerequisites.map(String) : [],
					competencyIds: [],
					...(n.optional ? { optional: true } : {}),
					...(n.integrativeCheckpoint ? { integrativeCheckpoint: true } : {}),
					estimatedMinutes: typeof n.estimatedMinutes === "number" && n.estimatedMinutes > 0 ? Math.round(n.estimatedMinutes) : 25,
					...(n.sourceRef ? { sourceRef: String(n.sourceRef) } : {}),
				}),
			);

			const sc = raw.scopeContract ?? {};
			const scopeContract: ScopeContract = {
				summary: String(sc.summary ?? "").trim() || `Study plan for ${params.goal.title}`,
				includedTopics: Array.isArray(sc.includedTopics) ? sc.includedTopics.map(String) : rawNodes.map((n) => n.title),
				excludedTopics: Array.isArray(sc.excludedTopics) ? sc.excludedTopics.map(String) : [],
				permittedAids: Array.isArray(sc.permittedAids) ? sc.permittedAids.map(String) : [],
				...(sc.examFormat ? { examFormat: String(sc.examFormat) } : {}),
				...(typeof sc.durationMinutes === "number" && sc.durationMinutes > 0
					? { durationMinutes: Math.round(sc.durationMinutes) }
					: {}),
				...(sc.gradingNotes ? { gradingNotes: String(sc.gradingNotes) } : {}),
				sourceAnchors: Array.isArray(sc.sourceAnchors) ? sc.sourceAnchors : [],
			};

			return {
				scopeContract,
				modules,
				nodes: sanitizeRoadmapNodes(rawNodes),
			};
		},
		systemPrompt: [
			"You design clear, structured, acyclic study roadmaps for students preparing for exams or self-paced learning goals.",
			"Group topics into 2–6 logical modules with 4–18 concrete nodes total.",
			"Every node must have a readable full title (no cryptic abbreviations), a concise description, exam/skill operators (e.g. 'explain', 'calculate', 'prove', 'compare'), realistic estimatedMinutes (15–45), and strictly acyclic prerequisite IDs.",
			"Mark stretch/bonus topics with optional=true, and include an integrativeCheckpoint=true capstone node when appropriate.",
			"Respect any excludedTopics or permittedAids mentioned in the student's clarifying answers.",
		].join("\n"),
		prompt: `Generate the complete editable scope contract and study roadmap (incorporating any attached scanned syllabus pages or images), then call submit_study_plan:\n\n${prompt}`,
		images: usableImages,
		engine: params.engine,
		signal: params.signal,
		maxTurns: 3,
		onStep: () => {},
		neverSubmitted: "Study plan assistant did not submit a study plan.",
	});
}

/** Deterministic offline fallback builder from a list of topic lines (no AI call required). */
export function buildManualStudyPlan(params: {
	title: string;
	topics: string[];
	excludedTopics?: string[];
	permittedAids?: string[];
}): GeneratedStudyPlan {
	const cleanTopics = params.topics.map((t) => t.trim()).filter(Boolean);
	const effectiveTopics = cleanTopics.length > 0 ? cleanTopics : [`Core concepts of ${params.title}`];
	const modules: RoadmapModule[] = [
		{ id: "mod_core", title: "Core Topics", description: "Main study milestones in order", order: 1 },
	];
	const nodes: RoadmapNode[] = effectiveTopics.map((topic, idx) => ({
		id: `node_${idx + 1}`,
		moduleId: "mod_core",
		title: topic,
		description: `Build solid independent understanding of ${topic}.`,
		operators: ["explain", "apply"],
		prerequisites: idx > 0 ? [`node_${idx}`] : [],
		competencyIds: [],
		estimatedMinutes: 25,
	}));
	return {
		scopeContract: {
			summary: `Study plan covering ${effectiveTopics.length} topic${effectiveTopics.length === 1 ? "" : "s"} for ${params.title}.`,
			includedTopics: effectiveTopics,
			excludedTopics: params.excludedTopics ?? [],
			permittedAids: params.permittedAids ?? [],
			sourceAnchors: [],
		},
		modules,
		nodes,
	};
}
