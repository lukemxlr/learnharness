/**
 * M3 Exams, Free Learning Goals, Study Plan Architect & Direct Session Launch Service (Zone-4 server layer).
 */

import { randomUUID } from "node:crypto";
import type {
	GoalKind,
	GoalStatus,
	GoalWithReadiness,
	LearningGoal,
	RoadmapModule,
	RoadmapNode,
	ScopeContract,
	ScopeMaterialCoverage,
} from "../core/contracts/goals.ts";
import type { SessionIntent, SessionLearningContext } from "../core/contracts/learner.ts";
import { emit } from "../core/events.ts";
import { sanitizeRoadmapNodes } from "../core/goals/dag.ts";
import { computeExamReadiness } from "../core/goals/readiness.ts";
import { buildCanonicalCompetencyMap, deriveAllCompetencyStates } from "../core/learner/status.ts";
import type { PiEngine } from "../agent/models.ts";
import {
	buildManualStudyPlan,
	generateStudyPlan,
	proposeArchitectQuestions,
} from "../agent/subagents/scope-architect.ts";
import { readAttachmentBytes, resolveAttachmentFile } from "./attachments.ts";
import { buildExamDaysByCompetency, ensureCompetency } from "./learner-memory.ts";
import { inspectPdfBytes } from "./pdf-page-inspector.ts";
import { resolveConfiguredRoleEngine } from "./role-engine.ts";
import { effectiveSettings, stores } from "./stores.ts";

function deriveStateMap(now = new Date()) {
	const competencies = stores.learnerStore.listCompetencies();
	const evidence = stores.learnerStore.readEvidence();
	const watchpoints = stores.learnerStore.listWatchpoints();
	const settings = effectiveSettings().learner;
	const examDays = buildExamDaysByCompetency(now);
	return {
		competencies,
		canonicalIdMap: buildCanonicalCompetencyMap(competencies),
		evidence,
		watchpoints,
		stateMap: deriveAllCompetencyStates(competencies, evidence, watchpoints, settings, {
			now,
			examDaysByCompetencyId: examDays,
			allCompetencies: competencies,
		}),
	};
}

export function listGoalsWithReadiness(now = new Date()): GoalWithReadiness[] {
	const goals = stores.goalsStore.listGoals();
	const { stateMap, canonicalIdMap, watchpoints, evidence } = deriveStateMap(now);
	const examSims = stores.examSimStore.listFullSimulations();
	return goals.map((goal) => ({
		goal,
		readiness: computeExamReadiness({
			goal,
			stateByCompetencyId: stateMap,
			watchpoints,
			evidence,
			examSims,
			canonicalIdMap,
			now,
		}),
	}));
}

export function getGoalWithReadiness(id: string, now = new Date()): GoalWithReadiness | null {
	const goal = stores.goalsStore.getGoal(id);
	if (!goal) return null;
	const { stateMap, canonicalIdMap, watchpoints, evidence } = deriveStateMap(now);
	const examSims = stores.examSimStore.listFullSimulations();
	return {
		goal,
		readiness: computeExamReadiness({
			goal,
			stateByCompetencyId: stateMap,
			watchpoints,
			evidence,
			examSims,
			canonicalIdMap,
			now,
		}),
	};
}

export function createGoal(input: {
	kind: GoalKind;
	title: string;
	subject: string;
	description?: string;
	examDate?: string;
	topics?: string[];
	excludedTopics?: string[];
	permittedAids?: string[];
}): LearningGoal {
	const nowIso = new Date().toISOString();
	const id = `goal_${Date.now().toString(36)}_${randomUUID().slice(0, 6)}`;
	const title = input.title.trim() || (input.kind === "exam" ? "Upcoming Exam" : "Learning Goal");
	const subject = input.subject.trim() || "General";

	const manual = input.topics?.length
		? buildManualStudyPlan({
				title,
				topics: input.topics,
				excludedTopics: input.excludedTopics,
				permittedAids: input.permittedAids,
			})
		: null;

	const goal: LearningGoal = {
		id,
		kind: input.kind,
		title,
		subject,
		...(input.description?.trim() ? { description: input.description.trim() } : {}),
		...(input.kind === "exam" && input.examDate ? { examDate: input.examDate } : {}),
		status: "active",
		materials: [],
		scopeContract: manual?.scopeContract ?? {
			summary: input.description?.trim() || "",
			includedTopics: [],
			excludedTopics: input.excludedTopics ?? [],
			permittedAids: input.permittedAids ?? [],
			sourceAnchors: [],
		},
		modules: manual?.modules ?? [],
		nodes: manual?.nodes ?? [],
		architectRounds: [],
		advisoryPivots: [],
		linkedSessionIds: [],
		linkedExamSimIds: [],
		createdAt: nowIso,
		updatedAt: nowIso,
	};

	// Auto-create & link M1 competencies for any initial manual nodes
	if (goal.nodes.length > 0) {
		goal.nodes = linkCompetenciesForNodes(goal, goal.nodes);
	}

	stores.goalsStore.saveGoal(goal);
	emit("goals-changed", { goalId: goal.id });
	return goal;
}

function linkCompetenciesForNodes(goal: LearningGoal, nodes: RoadmapNode[]): RoadmapNode[] {
	return nodes.map((node) => {
		if (node.competencyIds.length > 0) return node;
		const comp = ensureCompetency({
			subject: goal.subject,
			topic: node.title,
			title: node.title,
			goalId: goal.id,
			roadmapNodeId: node.id,
		});
		return { ...node, competencyIds: [comp.id] };
	});
}

export function updateGoal(
	id: string,
	patch: Partial<{
		title: string;
		subject: string;
		description: string;
		examDate: string | null;
		status: GoalStatus;
		scopeContract: ScopeContract;
		modules: RoadmapModule[];
		nodes: RoadmapNode[];
	}>,
): LearningGoal | null {
	const existing = stores.goalsStore.getGoal(id);
	if (!existing) return null;

	const next: LearningGoal = {
		...existing,
		...(patch.title !== undefined ? { title: patch.title.trim() || existing.title } : {}),
		...(patch.subject !== undefined ? { subject: patch.subject.trim() || existing.subject } : {}),
		...(patch.description !== undefined ? { description: patch.description.trim() } : {}),
		...(patch.status !== undefined ? { status: patch.status } : {}),
		...(patch.scopeContract !== undefined ? { scopeContract: patch.scopeContract } : {}),
		...(patch.modules !== undefined ? { modules: patch.modules } : {}),
		updatedAt: new Date().toISOString(),
	};

	if (patch.examDate === null) {
		delete next.examDate;
	} else if (typeof patch.examDate === "string" && next.kind === "exam") {
		next.examDate = patch.examDate;
	}

	if (patch.nodes !== undefined) {
		next.nodes = linkCompetenciesForNodes(next, sanitizeRoadmapNodes(patch.nodes));
	}

	stores.goalsStore.saveGoal(next);
	emit("goals-changed", { goalId: next.id });
	return next;
}

export function deleteGoal(id: string): boolean {
	const deleted = stores.goalsStore.deleteGoal(id);
	if (deleted) emit("goals-changed", { goalId: id });
	return deleted;
}

/** Attach an uploaded PDF (via /api/attachments) and inspect every page individually for transparent coverage. */
export async function attachMaterialToGoal(goalId: string, attachmentId: string): Promise<{
	goal: LearningGoal;
	coverage: ScopeMaterialCoverage;
} | null> {
	const goal = stores.goalsStore.getGoal(goalId);
	if (!goal) return null;
	const loaded = readAttachmentBytes(attachmentId);
	if (!loaded) throw new Error("Uploaded file could not be found.");

	const nowIso = new Date().toISOString();
	let coverage: ScopeMaterialCoverage;

	if (loaded.meta.mimeType === "application/pdf") {
		const inspected = await inspectPdfBytes(new Uint8Array(loaded.bytes), {
			renderVision: false,
		});
		coverage = {
			attachmentId,
			filename: loaded.meta.filename,
			addedAt: nowIso,
			pageCount: inspected.pageCount,
			textPages: inspected.summary.textPages,
			scannedPages: inspected.summary.scannedPages,
			annotatedPages: inspected.summary.annotatedPages,
			emptyPages: inspected.summary.emptyPages,
			unreadablePages: inspected.summary.unreadablePages,
			warnings: inspected.warnings,
			pages: inspected.pages,
		};
	} else {
		coverage = {
			attachmentId,
			filename: loaded.meta.filename,
			addedAt: nowIso,
			pageCount: 1,
			textPages: 0,
			scannedPages: 1,
			annotatedPages: 0,
			emptyPages: 0,
			unreadablePages: 0,
			warnings: [],
		};
	}

	const materials = [
		...goal.materials.filter((m) => m.attachmentId !== attachmentId),
		coverage,
	];
	const updated: LearningGoal = { ...goal, materials, updatedAt: nowIso };
	stores.goalsStore.saveGoal(updated);
	emit("goals-changed", { goalId });
	return { goal: updated, coverage };
}

async function gatherGoalMaterialsText(goal: LearningGoal): Promise<string> {
	const chunks: string[] = [];
	for (const mat of goal.materials) {
		const resolved = resolveAttachmentFile(mat.attachmentId);
		const loaded = resolved ? readAttachmentBytes(mat.attachmentId) : null;
		if (!loaded) continue;
		if (loaded.meta.mimeType === "application/pdf") {
			const inspected = await inspectPdfBytes(new Uint8Array(loaded.bytes), { renderVision: false });
			chunks.push(`### File: ${mat.filename} (${inspected.pageCount} pages)\n${inspected.combinedMarkdown}`);
		}
	}
	return chunks.join("\n\n");
}

export async function runGoalArchitect(
	goalId: string,
	action:
		| { type: "ask_questions"; extraContext?: string; engine?: PiEngine }
		| { type: "submit_answers"; round: number; answers: Record<string, { text?: string; selectedOptions?: string[] }> }
		| { type: "generate_plan"; extraContext?: string; engine?: PiEngine }
		| { type: "generate_manual"; topics: string[]; excludedTopics?: string[]; permittedAids?: string[] },
): Promise<{
	goal: LearningGoal;
	readyToGenerate?: boolean;
	rationale?: string;
}> {
	const goal = stores.goalsStore.getGoal(goalId);
	if (!goal) throw new Error("Goal not found.");
	const nowIso = new Date().toISOString();

	if (action.type === "submit_answers") {
		const rounds = goal.architectRounds.map((r) => {
			if (r.round !== action.round) return r;
			return {
				...r,
				answeredAt: nowIso,
				questions: r.questions.map((q) => {
					const ans = action.answers[q.id];
					return ans
						? {
								...q,
								...(ans.text !== undefined ? { answerText: ans.text } : {}),
								...(ans.selectedOptions !== undefined ? { selectedOptions: ans.selectedOptions } : {}),
							}
						: q;
				}),
			};
		});
		const updated: LearningGoal = { ...goal, architectRounds: rounds, updatedAt: nowIso };
		stores.goalsStore.saveGoal(updated);
		emit("goals-changed", { goalId });
		return { goal: updated };
	}

	if (action.type === "generate_manual") {
		const plan = buildManualStudyPlan({
			title: goal.title,
			topics: action.topics,
			excludedTopics: action.excludedTopics,
			permittedAids: action.permittedAids,
		});
		const linkedNodes = linkCompetenciesForNodes(goal, plan.nodes);
		const updated: LearningGoal = {
			...goal,
			scopeContract: { ...plan.scopeContract, confirmedAt: nowIso },
			modules: plan.modules,
			nodes: linkedNodes,
			updatedAt: nowIso,
		};
		stores.goalsStore.saveGoal(updated);
		emit("goals-changed", { goalId });
		emit("learner-memory-changed", {});
		return { goal: updated, readyToGenerate: true, rationale: "Study plan created from your topics." };
	}

	const materialsText = [await gatherGoalMaterialsText(goal), action.extraContext?.trim() ?? ""]
		.filter(Boolean)
		.join("\n\n");
	const existingCompetencies = stores.learnerStore.listCompetencies();

	if (action.type === "ask_questions") {
		const engine = action.engine ?? resolveConfiguredRoleEngine("scopeArchitect", { background: false });
		const res = await proposeArchitectQuestions({
			engine,
			goal,
			materialsText,
			existingCompetencies,
		});
		if (!res.readyToGenerate && res.questions.length > 0) {
			const nextRound = goal.architectRounds.length + 1;
			const updated: LearningGoal = {
				...goal,
				architectRounds: [
					...goal.architectRounds,
					{ round: nextRound, questions: res.questions, createdAt: nowIso },
				],
				updatedAt: nowIso,
			};
			stores.goalsStore.saveGoal(updated);
			emit("goals-changed", { goalId });
			return { goal: updated, readyToGenerate: false, rationale: res.rationale };
		}
		return { goal, readyToGenerate: true, rationale: res.rationale };
	}

	// action.type === "generate_plan"
	const engine = action.engine ?? resolveConfiguredRoleEngine("scopeArchitect", { background: false });
	const plan = await generateStudyPlan({
		engine,
		goal,
		materialsText,
		existingCompetencies,
	});
	const linkedNodes = linkCompetenciesForNodes(goal, plan.nodes);
	const updated: LearningGoal = {
		...goal,
		scopeContract: plan.scopeContract,
		modules: plan.modules,
		nodes: linkedNodes,
		updatedAt: nowIso,
	};
	stores.goalsStore.saveGoal(updated);
	emit("goals-changed", { goalId });
	emit("learner-memory-changed", {});
	return { goal: updated, readyToGenerate: true };
}

/** Direct core session launch for a goal / roadmap node (replaces private sessionStorage hacks). */
export function launchGoalSession(
	goalId: string,
	options: {
		nodeId?: string;
		mode: "teach" | "practice" | "blind_retest" | "contrast_drill";
	},
): { chatId: string; title: string; openingPrompt: string } {
	const goal = stores.goalsStore.getGoal(goalId);
	if (!goal) throw new Error("Goal not found.");
	const node = options.nodeId ? goal.nodes.find((n) => n.id === options.nodeId) : undefined;
	const kind = options.mode === "teach" ? undefined : ("practice" as const);
	const intent: SessionIntent = options.mode;

	const topicTitle = node?.title ?? goal.title;
	const titlePrefix =
		options.mode === "blind_retest"
			? "Check"
			: options.mode === "contrast_drill"
				? "Weak Spots"
				: options.mode === "practice"
					? "Practice"
					: goal.subject;
	const title = `${titlePrefix}: ${topicTitle}`;

	const compIds = node?.competencyIds ?? [];
	const hiddenWatchpointIds =
		options.mode === "blind_retest" || options.mode === "contrast_drill"
			? stores.learnerStore
					.listWatchpoints()
					.filter(
						(w) =>
							w.status === "active" &&
							(w.competencyIds.some((id) => compIds.includes(id)) ||
								w.subject.toLowerCase() === goal.subject.toLowerCase()),
					)
					.map((w) => w.id)
			: undefined;

	const learningContext: SessionLearningContext = {
		goalId: goal.id,
		...(node ? { roadmapNodeId: node.id } : {}),
		subject: goal.subject,
		topic: topicTitle,
		competencyIds: compIds,
		sessionIntent: intent,
		...(hiddenWatchpointIds?.length ? { hiddenWatchpointIds } : {}),
	};

	const chat = stores.chatStore.createChat(title, kind, learningContext);
	const strong = stores.settingsStore.readSettings()?.models?.strong;
	if (strong?.model) {
		stores.chatStore.saveSettings(chat.id, {
			model: { provider: strong.model.provider, id: strong.model.id },
			thinkingLevel: strong.thinkingLevel,
		});
	}

	const updatedGoal: LearningGoal = {
		...goal,
		linkedSessionIds: [chat.id, ...goal.linkedSessionIds.filter((id) => id !== chat.id)],
		updatedAt: new Date().toISOString(),
	};
	stores.goalsStore.saveGoal(updatedGoal);
	emit("goals-changed", { goalId: goal.id });

	const openingPrompt =
		options.mode === "blind_retest"
			? `Let's check my knowledge on "${topicTitle}" (${goal.subject}). Give me a fresh problem to solve without hints first.`
			: options.mode === "contrast_drill"
				? `Let's practice weak spots around "${topicTitle}" (${goal.subject}) with mixed problems where I have to decide which method to use.`
				: options.mode === "practice"
					? `Let's practice "${topicTitle}" for ${goal.title} (${goal.subject}).${node?.operators?.length ? ` Skills to test: ${node.operators.join(", ")}.` : ""}`
					: `Teach me "${topicTitle}" for ${goal.title} (${goal.subject}).${node?.description ? ` Focus: ${node.description}` : ""}${goal.scopeContract.excludedTopics.length ? ` Exclude: ${goal.scopeContract.excludedTopics.join(", ")}.` : ""}`;

	return { chatId: chat.id, title: chat.title, openingPrompt };
}
