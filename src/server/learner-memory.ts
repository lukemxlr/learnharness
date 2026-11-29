/**
 * M1 Learner Memory Service Layer (Zone-4 server layer).
 *
 * Coordinates:
 * - Deterministic, idempotent Layer-1 evidence capture right after `persistTurn(...)`.
 * - Orthogonal competency status & due-state derivation across linked exams/goals.
 * - Immutable audit-trail adjustments (`exclude`, `override`, `re_evaluate`).
 * - Competency merging without losing historical evidence.
 * - Content-fingerprinted, cooldown-guarded Memory Curator runs with 21-day TTL auto-archival.
 * - Spoiler-safe right-hand Session Side Panel view & silent-diagnostic Tutor Brief.
 */

import { createHash, randomUUID } from "node:crypto";
import type { ChatRecord } from "../core/contracts/chat.ts";
import type {
	AdjustmentAction,
	AdjustmentReasonCategory,
	CompetencyRecord,
	EvidenceAdjustment,
	EvidenceAssessment,
	EvidenceEntry,
	EvidenceOutcome,
	LearnerMemorySnapshot,
	LearnerObservation,
	MissClass,
	PracticeRung,
	Watchpoint,
} from "../core/contracts/learner.ts";
import { effectiveAssessmentOf, isEvidenceExcluded } from "../core/contracts/learner.ts";
import { emit } from "../core/events.ts";
import { daysUntilDate } from "../core/goals/readiness.ts";
import { computeUserAdjustmentStats } from "../core/learner/accuracy.ts";
import { buildSessionPanelView, buildTutorMemoryBrief, type SessionMemoryPanelView } from "../core/learner/brief.ts";
import {
	buildCanonicalCompetencyMap,
	deriveAllCompetencyStates,
	isIndependentUnassistedProof,
	resolveCanonicalCompetencyId,
	shouldAutoResolveWatchpoint,
} from "../core/learner/status.ts";
import { activeProblemOf } from "../core/native-messages.ts";
import type { QuestionAnswerData } from "../core/question-core.ts";
import type { PiEngine } from "../agent/models.ts";
import {
	hasForbiddenPsychologizing,
	runEvidenceReevaluator,
	runMemoryCurator,
	type CuratorDiffProposal,
} from "../agent/subagents/memory-curator.ts";
import { enqueueLearnerWork } from "../store/learner.ts";
import { resolveConfiguredRoleEngine } from "./role-engine.ts";
import { effectiveSettings, stores } from "./stores.ts";

const DAY_MS = 86_400_000;
const UNCONFIRMED_OBSERVATION_TTL_DAYS = 21;

function slugify(value: string): string {
	return value
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 48) || "general";
}

function mapPracticeOutcome(raw: unknown): EvidenceOutcome {
	switch (raw) {
		case "solved":
			return "solved";
		case "solvedWithHints":
			return "solved_with_hints";
		case "surrendered":
			return "surrendered";
		case "movedOn":
			return "moved_on";
		case "dismissed":
			return "dismissed";
		default:
			return "partial";
	}
}

function normalizeRung(raw: unknown): PracticeRung | null {
	return raw === "R0" || raw === "R1" || raw === "R2" || raw === "R3" || raw === "R4" || raw === "R5"
		? raw
		: null;
}

function normalizeMissClass(raw: unknown): MissClass | null {
	return raw === "cue" ||
		raw === "discrimination" ||
		raw === "execution" ||
		raw === "careless" ||
		raw === "structural"
		? raw
		: null;
}

/** Find or create a competency for (subject, topic/title) deterministically. */
export function ensureCompetency(params: {
	subject: string;
	topic: string;
	title?: string;
	goalId?: string;
	roadmapNodeId?: string;
}): CompetencyRecord {
	const subject = params.subject.trim() || "General";
	const topic = params.topic.trim() || "General";
	const title = (params.title ?? topic).trim() || topic;
	const existingAll = stores.learnerStore.listCompetencies();
	const found = existingAll.find(
		(c) =>
			!c.archived &&
			!c.mergedIntoId &&
			c.subject.toLowerCase() === subject.toLowerCase() &&
			(c.title.toLowerCase() === title.toLowerCase() ||
				c.topic.toLowerCase() === topic.toLowerCase() ||
				c.aliases.some((a) => a.toLowerCase() === title.toLowerCase())),
	);
	const now = new Date().toISOString();
	if (found) {
		let dirty = false;
		const next: CompetencyRecord = { ...found };
		if (params.goalId && !next.goalIds.includes(params.goalId)) {
			next.goalIds = [...next.goalIds, params.goalId];
			dirty = true;
		}
		if (params.roadmapNodeId && !next.roadmapNodeIds.includes(params.roadmapNodeId)) {
			next.roadmapNodeIds = [...next.roadmapNodeIds, params.roadmapNodeId];
			dirty = true;
		}
		if (dirty) {
			next.updatedAt = now;
			stores.learnerStore.upsertCompetency(next);
		}
		return next;
	}

	const id = `comp_${slugify(subject)}_${slugify(title)}_${randomUUID().slice(0, 6)}`;
	const created: CompetencyRecord = {
		id,
		subject,
		topic,
		title,
		aliases: [],
		goalIds: params.goalId ? [params.goalId] : [],
		roadmapNodeIds: params.roadmapNodeId ? [params.roadmapNodeId] : [],
		createdAt: now,
		updatedAt: now,
	};
	return stores.learnerStore.upsertCompetency(created);
}

/**
 * Deterministic, idempotent Layer-1 evidence capture after `persistTurn(...)`.
 * Runs for BOTH `teach` and `practice` sessions without touching any LLM.
 */
export function recordTurnEvidence(chat: ChatRecord): { recordedCount: number; resolvedWatchpoints: number } {
	const ctx = chat.learningContext;
	const subject = ctx?.subject?.trim() || "General";
	const topic = ctx?.topic?.trim() || chat.title || "General";
	const nowIso = new Date().toISOString();

	const allCompsAtStart = stores.learnerStore.listCompetencies();
	const canonicalIdMap = buildCanonicalCompetencyMap(allCompsAtStart);
	const activeCompIds = new Set(allCompsAtStart.filter((c) => !c.archived && !c.mergedIntoId).map((c) => c.id));
	let targetCompIds: string[] = [];
	if (ctx?.competencyIds?.length) {
		targetCompIds = [
			...new Set(
				ctx.competencyIds
					.map((id) => resolveCanonicalCompetencyId(id, canonicalIdMap))
					.filter((id) => activeCompIds.has(id)),
			),
		];
	}

	const ensureTargetCompIds = (fallbackTopic: string): string[] => {
		if (targetCompIds.length > 0) return targetCompIds;
		const comp = ensureCompetency({
			subject,
			topic: fallbackTopic || topic,
			title: fallbackTopic || topic,
			goalId: ctx?.goalId,
			roadmapNodeId: ctx?.roadmapNodeId,
		});
		targetCompIds = [comp.id];
		return targetCompIds;
	};

	let recordedCount = 0;
	const newlyCreatedEntries: EvidenceEntry[] = [];

	// Track the most recently posed practice problem so `conclude` inherits its statement/mode
	let latestProblem: { statement: string; mode?: string; target?: string[] } | null = null;
	// Track last learner thinking text for evidence summary
	let latestThinkingText = "";

	for (const msg of chat.messages) {
		const msgTs =
			typeof (msg as { timestamp?: unknown }).timestamp === "number"
				? new Date((msg as { timestamp: number }).timestamp).toISOString()
				: chat.updatedAt || nowIso;

		if (msg.role === "custom" && msg.customType === "practice-thinking") {
			if (typeof msg.content === "string" && msg.content.trim()) {
				latestThinkingText = msg.content.trim().slice(0, 400);
			}
		}

		// 1. Practice problem pose & conclude tool calls
		if (msg.role === "assistant" && Array.isArray(msg.content)) {
			for (const part of msg.content) {
				if (!part || typeof part !== "object" || (part as { type?: string }).type !== "toolCall") continue;
				const call = part as { id?: string; name?: string; arguments?: Record<string, unknown> };
				if (!call.id || !call.name) continue;

				if (call.name === "problem") {
					const args = call.arguments ?? {};
					latestProblem = {
						statement: typeof args.statement === "string" ? args.statement.trim() : topic,
						mode: typeof args.mode === "string" ? args.mode : undefined,
						target: Array.isArray(args.target) ? args.target.map(String) : undefined,
					};
					latestThinkingText = "";
				} else if (call.name === "conclude") {
					const args = call.arguments ?? {};
					const outcome = mapPracticeOutcome(args.outcome);
					if (outcome === "dismissed") {
						latestProblem = null;
						continue;
					}
					const rung = normalizeRung(args.rung);
					const missClass = normalizeMissClass(args.missClass);
					const verdict = typeof args.verdict === "string" && args.verdict.trim()
						? args.verdict.trim()
						: `Practice concluded (${outcome}).`;
					const compIds = ensureTargetCompIds(topic);
					const dedupeKey = `chat:${chat.id}:conclude:${call.id}`;

					const modeRaw = latestProblem?.mode;
					const questionMode =
						modeRaw === "recall" || modeRaw === "discrimination" || modeRaw === "composition"
							? modeRaw
							: "recall";

					const entry: EvidenceEntry = {
						id: `ev_${randomUUID().slice(0, 12)}`,
						dedupeKey,
						at: msgTs,
						sourceKind: "practice",
						chatId: chat.id,
						toolCallId: call.id,
						...(ctx?.goalId ? { goalId: ctx.goalId } : {}),
						...(ctx?.roadmapNodeId ? { roadmapNodeId: ctx.roadmapNodeId } : {}),
						subject,
						topic,
						competencyIds: compIds,
						questionMode,
						...(ctx?.sessionIntent === "blind_retest" ? { isBlindRetest: true } : {}),
						...(ctx?.sessionIntent === "contrast_drill" ? { isContrastDrill: true } : {}),
						promptSummary: (latestProblem?.statement || topic).slice(0, 280),
						...(latestThinkingText ? { learnerAnswerSummary: latestThinkingText } : {}),
						original: {
							outcome,
							rung,
							missClass,
							verdict,
							gradingMethod: "ai_assessment",
						},
						adjustments: [],
					};

					const res = stores.learnerStore.appendEvidence(entry);
					if (res.created) {
						recordedCount++;
						newlyCreatedEntries.push(res.entry);
					}
					latestProblem = null;
				}
			}
		}

		// 2. Teach/Probe question answers (`quiz`, `probe`, `explain`, `recall`)
		if (msg.role === "toolResult" && msg.details && typeof msg.details === "object") {
			const details = msg.details as Partial<QuestionAnswerData>;
			if (details.dismissed) continue;
			if (details.kind !== "quiz" && details.kind !== "explain") continue;
			const toolCallId = (msg as { toolCallId?: string }).toolCallId;
			if (!toolCallId) continue;

			const compIds = ensureTargetCompIds(topic);
			const dedupeKey = `chat:${chat.id}:question:${toolCallId}`;

			const isQuiz = details.kind === "quiz";
			const outcome: EvidenceOutcome = isQuiz
				? details.dontKnow
					? "surrendered"
					: details.correct
						? "solved"
						: "incorrect"
				: details.dontKnow
					? "surrendered"
					: "ungraded";

			const verdict = isQuiz
				? details.dontKnow
					? "Marked 'I don't know'."
					: details.correct
						? "Answered multiple-choice check correctly."
						: "Selected an incorrect option on multiple-choice check."
				: details.dontKnow
					? "Marked 'I don't know'."
					: "Submitted free-recall explanation (not graded yet).";

			const answerSummary =
				details.text?.trim() ||
				details.thinking?.trim() ||
				(Array.isArray(details.answers) ? details.answers.map((a) => a.label).join(", ") : undefined);

			const entry: EvidenceEntry = {
				id: `ev_${randomUUID().slice(0, 12)}`,
				dedupeKey,
				at: details.answeredAt || msgTs,
				sourceKind: isQuiz ? "quiz" : "explain",
				chatId: chat.id,
				toolCallId,
				...(ctx?.goalId ? { goalId: ctx.goalId } : {}),
				...(ctx?.roadmapNodeId ? { roadmapNodeId: ctx.roadmapNodeId } : {}),
				subject,
				topic,
				competencyIds: compIds,
				questionMode: isQuiz ? "multiple_choice" : "free_recall",
				...(details.confidence !== undefined ? { confidence: details.confidence } : {}),
				...(details.confidenceTouched !== undefined ? { confidenceTouched: details.confidenceTouched } : {}),
				promptSummary: (details.questionText || topic).slice(0, 280),
				...(answerSummary ? { learnerAnswerSummary: answerSummary.slice(0, 400) } : {}),
				original: {
					outcome,
					rung: isQuiz ? null : null,
					missClass: outcome === "incorrect" || outcome === "surrendered" ? "cue" : null,
					verdict,
					gradingMethod: isQuiz ? "deterministic" : "ai_assessment",
				},
				adjustments: [],
			};

			const res = stores.learnerStore.appendEvidence(entry);
			if (res.created) {
				recordedCount++;
				newlyCreatedEntries.push(res.entry);
			}
		}
	}

	// Deterministic watchpoint creation & auto-resolution for newly added evidence
	let resolvedWatchpoints = 0;
	if (newlyCreatedEntries.length > 0) {
		const watchpoints = stores.learnerStore.listWatchpoints();
		let wpDirty = false;

		const latestCanonicalMap = buildCanonicalCompetencyMap(stores.learnerStore.listCompetencies());
		for (const entry of newlyCreatedEntries) {
			// Check auto-resolution first
			for (const wp of watchpoints) {
				if (shouldAutoResolveWatchpoint(wp, entry, latestCanonicalMap)) {
					wp.status = "resolved";
					wp.resolvedByEvidenceId = entry.id;
					wp.resolvedAt = entry.at;
					wp.updatedAt = nowIso;
					resolvedWatchpoints++;
					wpDirty = true;
				}
			}

			// Create deterministic watchpoint on explicit practice misses/struggles
			const eff = effectiveAssessmentOf(entry).assessment;
			if (
				entry.sourceKind === "practice" &&
				(eff.outcome === "incorrect" ||
					eff.outcome === "surrendered" ||
					eff.outcome === "moved_on" ||
					(eff.outcome === "solved_with_hints" && eff.missClass !== null))
			) {
				const missClass: MissClass = eff.missClass ?? "execution";
				const existingActive = watchpoints.find(
					(w) =>
						w.status === "active" &&
						w.missClass === missClass &&
						w.competencyIds.some((cid) => entry.competencyIds.includes(cid)),
				);
				if (existingActive) {
					if (!existingActive.evidenceIds.includes(entry.id)) {
						existingActive.evidenceIds = [...existingActive.evidenceIds, entry.id];
						existingActive.updatedAt = nowIso;
						wpDirty = true;
					}
				} else {
					watchpoints.push({
						id: `wp_${randomUUID().slice(0, 10)}`,
						subject: entry.subject,
						topic: entry.topic,
						competencyIds: entry.competencyIds,
						title: `${entry.topic}: ${missClass === "discrimination" ? "choosing the right method" : missClass === "cue" ? "spotting the starting cue" : missClass === "structural" ? "core concept gap" : missClass === "careless" ? "small calculation slips" : "execution steps"}`,
						pattern: eff.verdict.slice(0, 260),
						missClass,
						status: "active",
						evidenceIds: [entry.id],
						createdAt: entry.at,
						updatedAt: nowIso,
						source: "deterministic",
					});
					wpDirty = true;
				}
			}
		}

		if (wpDirty) {
			stores.learnerStore.saveWatchpoints(watchpoints);
		}
		emit("learner-memory-changed", { chatId: chat.id });
	}

	return { recordedCount, resolvedWatchpoints };
}

/** Compute nearest upcoming exam day count per competency for sprint refresh tightening. */
export function buildExamDaysByCompetency(now = new Date()): Map<string, number> {
	const map = new Map<string, number>();
	const canonicalMap = buildCanonicalCompetencyMap(stores.learnerStore.listCompetencies());
	for (const goal of stores.goalsStore.listGoals()) {
		if (goal.status !== "active" || goal.kind !== "exam" || !goal.examDate) continue;
		const days = daysUntilDate(goal.examDate, now);
		if (days === null || days < 0) continue;
		for (const node of goal.nodes) {
			for (const rawCid of node.competencyIds) {
				const cid = resolveCanonicalCompetencyId(rawCid, canonicalMap);
				const prev = map.get(cid);
				if (prev === undefined || days < prev) map.set(cid, days);
			}
		}
	}
	return map;
}

function isWatchpointStruggleEvidence(entry: EvidenceEntry): boolean {
	if (isEvidenceExcluded(entry)) return false;
	const { assessment } = effectiveAssessmentOf(entry);
	if (
		assessment.outcome === "incorrect" ||
		assessment.outcome === "surrendered" ||
		assessment.outcome === "moved_on"
	) {
		return true;
	}
	if (assessment.outcome === "solved_with_hints" && assessment.missClass !== null) {
		return true;
	}
	if (assessment.outcome === "partial" && (assessment.score ?? 0) < 0.6) {
		return true;
	}
	return false;
}

/**
 * Reconcile watchpoints against the current effective evidence ledger:
 * - Resolves deterministic watchpoints whose supporting struggle entries were all excluded or overridden/re-evaluated to solved.
 * - Auto-resolves active watchpoints when a subsequent valid unassisted R0 proof exists (e.g. after AI re-evaluation or exam commit).
 * - Reopens a watchpoint if its `resolvedByEvidenceId` was excluded or downgraded and no other valid R0 proof supersedes it.
 */
export function reconcileWatchpointsSync(now = new Date()): { resolved: number; reopened: number } {
	const nowIso = now.toISOString();
	const competencies = stores.learnerStore.listCompetencies();
	const canonicalMap = buildCanonicalCompetencyMap(competencies);
	const allEvidence = stores.learnerStore.readEvidence();
	const evidenceById = new Map(allEvidence.map((e) => [e.id, e]));
	const sortedEvidence = [...allEvidence].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
	const watchpoints = stores.learnerStore.listWatchpoints();

	let resolved = 0;
	let reopened = 0;
	let dirty = false;

	const findResolvingProof = (wp: Watchpoint): EvidenceEntry | undefined => {
		const probeWp: Watchpoint = { ...wp, status: "active" };
		for (const ev of sortedEvidence) {
			if (shouldAutoResolveWatchpoint(probeWp, ev, canonicalMap)) {
				return ev;
			}
		}
		return undefined;
	};

	for (const wp of watchpoints) {
		if (wp.status === "active") {
			const proof = findResolvingProof(wp);
			if (proof) {
				wp.status = "resolved";
				wp.resolvedByEvidenceId = proof.id;
				wp.resolvedAt = proof.at;
				wp.updatedAt = nowIso;
				resolved++;
				dirty = true;
				continue;
			}
			if (wp.source === "deterministic" && wp.evidenceIds.length > 0) {
				const stillSupported = wp.evidenceIds.some((id) => {
					const ev = evidenceById.get(id);
					return ev ? isWatchpointStruggleEvidence(ev) : false;
				});
				if (!stillSupported) {
					wp.status = "resolved";
					wp.resolvedAt = nowIso;
					wp.updatedAt = nowIso;
					resolved++;
					dirty = true;
				}
			}
		} else if (wp.status === "resolved" && wp.resolvedByEvidenceId) {
			const resolver = evidenceById.get(wp.resolvedByEvidenceId);
			const resolverStillValid =
				Boolean(resolver) &&
				!isEvidenceExcluded(resolver!) &&
				isIndependentUnassistedProof(resolver!) &&
				Date.parse(resolver!.at) >= Date.parse(wp.createdAt);
			if (!resolverStillValid) {
				const altProof = findResolvingProof(wp);
				if (altProof) {
					wp.resolvedByEvidenceId = altProof.id;
					wp.resolvedAt = altProof.at;
					wp.updatedAt = nowIso;
					dirty = true;
				} else {
					const stillSupported =
						wp.source !== "deterministic" ||
						wp.evidenceIds.length === 0 ||
						wp.evidenceIds.some((id) => {
							const ev = evidenceById.get(id);
							return ev ? isWatchpointStruggleEvidence(ev) : false;
						});
					if (stillSupported) {
						wp.status = "active";
						delete wp.resolvedByEvidenceId;
						delete wp.resolvedAt;
						wp.updatedAt = nowIso;
						reopened++;
						dirty = true;
					}
				}
			}
		}
	}

	if (dirty) {
		stores.learnerStore.saveWatchpoints(watchpoints);
	}
	return { resolved, reopened };
}

/** Auto-archive expired 21-day unconfirmed observations on read. */
function enforceObservationTtl(observations: LearnerObservation[], now = new Date()): { items: LearnerObservation[]; changed: boolean } {
	let changed = false;
	const nowMs = now.getTime();
	const nowIso = now.toISOString();
	const next = observations.map((obs) => {
		if (obs.status === "unconfirmed" && obs.expiresAt && Date.parse(obs.expiresAt) <= nowMs) {
			changed = true;
			return {
				...obs,
				status: "archived" as const,
				archivedReason: "Expired after 21 days without a second independent confirmation.",
				updatedAt: nowIso,
			};
		}
		return obs;
	});
	return { items: next, changed };
}

export function getLearnerMemorySnapshot(now = new Date()): LearnerMemorySnapshot {
	const competenciesRaw = stores.learnerStore.listCompetencies();
	const evidence = stores.learnerStore.readEvidence();
	const watchpoints = stores.learnerStore.listWatchpoints();
	const rawObs = stores.learnerStore.listObservations();
	const ttlResult = enforceObservationTtl(rawObs, now);
	if (ttlResult.changed) {
		// Persist expired observations asynchronously through the serial queue (never unlocked write-on-read)
		void enqueueLearnerWork(() => {
			const freshObs = stores.learnerStore.listObservations();
			const freshTtl = enforceObservationTtl(freshObs, now);
			if (freshTtl.changed) stores.learnerStore.saveObservations(freshTtl.items);
		});
	}
	const observations = ttlResult.items;
	const curatorState = stores.learnerStore.readCuratorState();
	const settings = effectiveSettings().learner;
	const examDaysMap = buildExamDaysByCompetency(now);

	const activeComps = competenciesRaw.filter((c) => !c.archived && !c.mergedIntoId);
	const canonicalMap = buildCanonicalCompetencyMap(competenciesRaw);
	const canonicalCompetencyIds: Record<string, string> = {};
	for (const [sourceId, targetId] of canonicalMap.entries()) {
		if (sourceId !== targetId) canonicalCompetencyIds[sourceId] = targetId;
	}
	const stateMap = deriveAllCompetencyStates(activeComps, evidence, watchpoints, settings, {
		now,
		examDaysByCompetencyId: examDaysMap,
		allCompetencies: competenciesRaw,
	});

	const competencies = activeComps
		.map((c) => ({
			...c,
			state: stateMap.get(c.id)!,
		}))
		.sort((a, b) => a.subject.localeCompare(b.subject) || a.title.localeCompare(b.title));

	const subjectsSet = new Set<string>();
	const topicsBySubject: Record<string, Set<string>> = {};
	for (const c of competencies) {
		subjectsSet.add(c.subject);
		(topicsBySubject[c.subject] ??= new Set()).add(c.topic);
	}
	for (const e of evidence) {
		if (e.subject) {
			subjectsSet.add(e.subject);
			(topicsBySubject[e.subject] ??= new Set()).add(e.topic);
		}
	}

	return {
		competencies,
		canonicalCompetencyIds,
		evidence: [...evidence].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)),
		watchpoints: [...watchpoints].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)),
		observations: [...observations].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)),
		adjustmentStats: computeUserAdjustmentStats(evidence),
		curatorState,
		subjects: [...subjectsSet].sort((a, b) => a.localeCompare(b)),
		topicsBySubject: Object.fromEntries(
			Object.entries(topicsBySubject).map(([k, v]) => [k, [...v].sort((a, b) => a.localeCompare(b))]),
		),
	};
}

export async function adjustEvidenceEntry(
	evidenceId: string,
	input: {
		action: AdjustmentAction;
		reasonCategory: AdjustmentReasonCategory;
		note?: string;
		overrideAssessment?: Partial<EvidenceAssessment>;
		engine?: PiEngine;
	},
): Promise<EvidenceEntry | null> {
	const initialEntry = stores.learnerStore.getEvidence(evidenceId);
	if (!initialEntry) return null;

	// Run any slow LLM re-evaluation OUTSIDE the serial store lock so concurrent turns never block.
	let precomputedReeval: { assessment: EvidenceAssessment; model: string } | null = null;
	if (input.action === "re_evaluate") {
		const engine = input.engine ?? resolveConfiguredRoleEngine("memoryReevaluator", { background: false });
		const assessment = await runEvidenceReevaluator({
			engine,
			entry: initialEntry,
			learnerNote: input.note?.trim() || "Please re-check this assessment fairly.",
			reasonCategory: input.reasonCategory,
		});
		precomputedReeval = {
			assessment,
			model: `${engine.model.provider}:${engine.model.id}`,
		};
	}

	return enqueueLearnerWork(() => {
		const entry = stores.learnerStore.getEvidence(evidenceId);
		if (!entry) return null;

		const nowIso = new Date().toISOString();
		let adjustment: EvidenceAdjustment;

		if (input.action === "exclude" || input.action === "restore") {
			adjustment = {
				id: `adj_${randomUUID().slice(0, 10)}`,
				at: nowIso,
				action: input.action,
				reasonCategory: input.reasonCategory,
				...(input.note?.trim() ? { note: input.note.trim() } : {}),
				actor: "learner",
				isManualOverride: true,
			};
		} else if (input.action === "override") {
			const prev = effectiveAssessmentOf(entry).assessment;
			const nextAssessment: EvidenceAssessment = {
				outcome: input.overrideAssessment?.outcome ?? prev.outcome,
				rung: input.overrideAssessment?.rung !== undefined ? input.overrideAssessment.rung : prev.rung,
				missClass: input.overrideAssessment?.missClass !== undefined ? input.overrideAssessment.missClass : prev.missClass,
				...(input.overrideAssessment?.score !== undefined ? { score: input.overrideAssessment.score } : {}),
				verdict: input.overrideAssessment?.verdict?.trim() || input.note?.trim() || prev.verdict,
				gradingMethod: "manual",
			};
			adjustment = {
				id: `adj_${randomUUID().slice(0, 10)}`,
				at: nowIso,
				action: "override",
				reasonCategory: input.reasonCategory,
				...(input.note?.trim() ? { note: input.note.trim() } : {}),
				actor: "learner",
				// Manual overrides NEVER count as independent spaced R0 proofs!
				isManualOverride: true,
				newAssessment: nextAssessment,
			};
		} else {
			adjustment = {
				id: `adj_${randomUUID().slice(0, 10)}`,
				at: nowIso,
				action: "re_evaluate",
				reasonCategory: input.reasonCategory,
				...(input.note?.trim() ? { note: input.note.trim() } : {}),
				actor: "ai_reevaluator",
				isManualOverride: false,
				newAssessment: precomputedReeval!.assessment,
				model: precomputedReeval!.model,
			};
		}

		const updated = stores.learnerStore.appendEvidenceAdjustment(evidenceId, adjustment);
		if (updated) {
			reconcileWatchpointsSync();
			emit("learner-memory-changed", { chatId: updated.chatId });
		}
		return updated;
	});
}

export async function mergeCompetencies(sourceIds: readonly string[], targetId: string): Promise<CompetencyRecord | null> {
	return enqueueLearnerWork(() => {
		const all = stores.learnerStore.listCompetencies();
		const target = all.find((c) => c.id === targetId && !c.mergedIntoId);
		if (!target) return null;
		const sourceSet = new Set(sourceIds.filter((id) => id !== targetId));
		if (sourceSet.size === 0) return target;

		const nowIso = new Date().toISOString();
		const aliasSet = new Set(target.aliases);
		const goalSet = new Set(target.goalIds);
		const nodeSet = new Set(target.roadmapNodeIds);

		const updatedComps = all.map((c) => {
			if (!sourceSet.has(c.id)) return c;
			aliasSet.add(c.title);
			for (const a of c.aliases) aliasSet.add(a);
			for (const gid of c.goalIds) goalSet.add(gid);
			for (const nid of c.roadmapNodeIds) nodeSet.add(nid);
			return { ...c, mergedIntoId: targetId, archived: true, updatedAt: nowIso };
		});

		const nextTarget: CompetencyRecord = {
			...target,
			aliases: [...aliasSet].filter((a) => a.toLowerCase() !== target.title.toLowerCase()),
			goalIds: [...goalSet],
			roadmapNodeIds: [...nodeSet],
			updatedAt: nowIso,
		};
		stores.learnerStore.saveCompetencies(
			updatedComps.map((c) => (c.id === targetId ? nextTarget : c)),
		);

		// Remap watchpoints & observations cleanly
		const remap = (ids: string[]) => [...new Set(ids.map((id) => (sourceSet.has(id) ? targetId : id)))];
		const watchpoints = stores.learnerStore.listWatchpoints().map((w) => ({
			...w,
			competencyIds: remap(w.competencyIds),
		}));
		stores.learnerStore.saveWatchpoints(watchpoints);

		const observations = stores.learnerStore.listObservations().map((o) => ({
			...o,
			competencyIds: remap(o.competencyIds),
		}));
		stores.learnerStore.saveObservations(observations);

		// Remap roadmap nodes on any goals referencing merged IDs
		for (const goal of stores.goalsStore.listGoals()) {
			let goalDirty = false;
			const nodes = goal.nodes.map((n) => {
				const remapped = remap(n.competencyIds);
				if (remapped.join(",") !== n.competencyIds.join(",")) goalDirty = true;
				return { ...n, competencyIds: remapped };
			});
			if (goalDirty) {
				stores.goalsStore.saveGoal({ ...goal, nodes, updatedAt: nowIso });
			}
		}

		reconcileWatchpointsSync();
		emit("learner-memory-changed", { competencyId: targetId });
		return nextTarget;
	});
}

/** Archive (soft-delete) a topic from the Learning Profile while keeping underlying history safe. */
export async function archiveCompetency(id: string): Promise<CompetencyRecord | null> {
	return enqueueLearnerWork(() => {
		const existing = stores.learnerStore.getCompetency(id);
		if (!existing) return null;
		const updated: CompetencyRecord = {
			...existing,
			archived: true,
			updatedAt: new Date().toISOString(),
		};
		stores.learnerStore.upsertCompetency(updated);
		emit("learner-memory-changed", { competencyId: updated.id });
		return updated;
	});
}

function computeCuratorFingerprint(evidence: readonly EvidenceEntry[], watchpoints: readonly Watchpoint[]): string {
	const hash = createHash("sha256");
	for (const e of evidence) {
		hash.update(`${e.id}:${e.adjustments.length};`);
	}
	for (const w of watchpoints) {
		hash.update(`${w.id}:${w.status}:${w.evidenceIds.length};`);
	}
	return hash.digest("hex").slice(0, 24);
}

function applyCuratorDiff(diff: CuratorDiffProposal, now = new Date()): { watchpointsChanged: number; observationsChanged: number } {
	const nowIso = now.toISOString();
	const expiresIso = new Date(now.getTime() + UNCONFIRMED_OBSERVATION_TTL_DAYS * DAY_MS).toISOString();

	const watchpoints = stores.learnerStore.listWatchpoints();
	const evidenceById = new Map(stores.learnerStore.readEvidence().map((e) => [e.id, e]));
	const canonicalMap = buildCanonicalCompetencyMap(stores.learnerStore.listCompetencies());
	let watchpointsChanged = 0;

	for (const res of diff.watchpointResolutions) {
		const target = watchpoints.find((w) => w.id === res.watchpointId && w.status === "active");
		const proof = evidenceById.get(res.resolvedByEvidenceId);
		if (target && proof && shouldAutoResolveWatchpoint(target, proof, canonicalMap)) {
			target.status = "resolved";
			target.resolvedByEvidenceId = proof.id;
			target.resolvedAt = proof.at;
			target.updatedAt = nowIso;
			watchpointsChanged++;
		}
	}

	for (const prop of diff.watchpointUpserts) {
		const existing = prop.id
			? watchpoints.find((w) => w.id === prop.id)
			: watchpoints.find(
					(w) =>
						w.status === "active" &&
						w.subject.toLowerCase() === prop.subject.toLowerCase() &&
						w.title.toLowerCase() === prop.title.toLowerCase(),
				);
		if (existing) {
			existing.title = prop.title;
			existing.pattern = prop.pattern;
			existing.missClass = prop.missClass;
			existing.competencyIds = [...new Set([...existing.competencyIds, ...prop.competencyIds])];
			existing.evidenceIds = [...new Set([...existing.evidenceIds, ...prop.evidenceIds])];
			existing.updatedAt = nowIso;
			watchpointsChanged++;
		} else {
			watchpoints.push({
				id: `wp_${randomUUID().slice(0, 10)}`,
				subject: prop.subject,
				topic: prop.topic,
				competencyIds: prop.competencyIds,
				title: prop.title,
				pattern: prop.pattern,
				missClass: prop.missClass,
				status: "active",
				evidenceIds: prop.evidenceIds,
				createdAt: nowIso,
				updatedAt: nowIso,
				source: "curator",
			});
			watchpointsChanged++;
		}
	}

	if (watchpointsChanged > 0) stores.learnerStore.saveWatchpoints(watchpoints);

	const observations = stores.learnerStore.listObservations();
	let observationsChanged = 0;

	for (const prop of diff.observationUpserts) {
		// Defense-in-depth anti-psychologizing gate even if a caller passes a diff directly
		if (
			hasForbiddenPsychologizing(prop.statement) ||
			hasForbiddenPsychologizing(prop.falsificationCondition) ||
			!prop.falsificationCondition.trim()
		) {
			continue;
		}
		const existing = prop.id
			? observations.find((o) => o.id === prop.id)
			: observations.find(
					(o) => o.status !== "archived" && o.statement.toLowerCase() === prop.statement.toLowerCase(),
				);
		if (existing) {
			const mergedEvidenceIds = [...new Set([...existing.evidenceIds, ...prop.evidenceIds])];
			const confirmed = existing.userConfirmed === true || mergedEvidenceIds.length >= 2;
			existing.statement = prop.statement;
			existing.falsificationCondition = prop.falsificationCondition;
			existing.evidenceIds = mergedEvidenceIds;
			existing.status = confirmed ? "confirmed" : "unconfirmed";
			if (confirmed) delete existing.expiresAt;
			existing.updatedAt = nowIso;
			observationsChanged++;
		} else {
			const uniqueEv = [...new Set(prop.evidenceIds)];
			const confirmed = uniqueEv.length >= 2;
			observations.push({
				id: `obs_${randomUUID().slice(0, 10)}`,
				kind: prop.kind,
				scope: prop.scope,
				...(prop.subject ? { subject: prop.subject } : {}),
				...(prop.topic ? { topic: prop.topic } : {}),
				competencyIds: prop.competencyIds,
				statement: prop.statement,
				falsificationCondition: prop.falsificationCondition,
				evidenceIds: uniqueEv,
				status: confirmed ? "confirmed" : "unconfirmed",
				...(confirmed ? {} : { expiresAt: expiresIso }),
				createdAt: nowIso,
				updatedAt: nowIso,
			});
			observationsChanged++;
		}
	}

	if (observationsChanged > 0) stores.learnerStore.saveObservations(observations);
	return { watchpointsChanged, observationsChanged };
}

let curatorInFlight = false;
let lazyCuratorTimer: ReturnType<typeof setTimeout> | null = null;

/** True while a Memory Curator LLM run is currently executing. */
export function isMemoryCuratorRunning(): boolean {
	return curatorInFlight;
}

/** Quiet inactivity window after the last chat turn before lazy background curation runs. */
export const DEFAULT_LAZY_CURATOR_IDLE_MS = 90_000;
/** Minimum active evidence count required before automatic lazy curation fires (manual runs still allow >= 1). */
export const MIN_ACTIVE_EVIDENCE_FOR_LAZY_CURATOR = 3;

/** Cancel any queued idle lazy-curator timer (e.g., when the learner starts a new turn or runs curation manually). */
export function cancelPendingLazyMemoryCurator(): void {
	if (lazyCuratorTimer) {
		clearTimeout(lazyCuratorTimer);
		lazyCuratorTimer = null;
	}
}

export async function runMemoryCuratorNow(options: {
	force?: boolean;
	engine?: PiEngine;
	signal?: AbortSignal;
} = {}): Promise<{ status: "ok" | "skipped" | "error"; summary: string; watchpointsChanged?: number; observationsChanged?: number }> {
	cancelPendingLazyMemoryCurator();
	if (curatorInFlight) {
		return { status: "skipped", summary: "Memory update already in progress." };
	}

	const settings = effectiveSettings().learner;
	if (!options.force && !settings.curatorEnabled) {
		return { status: "skipped", summary: "Automatic memory updates are paused in Settings." };
	}

	const evidence = stores.learnerStore.readEvidence();
	const watchpoints = stores.learnerStore.listWatchpoints();
	const state = stores.learnerStore.readCuratorState();
	const fingerprint = computeCuratorFingerprint(evidence, watchpoints);

	if (evidence.filter((e) => !isEvidenceExcluded(e)).length === 0) {
		return { status: "skipped", summary: "No learning history to review yet." };
	}

	if (!options.force) {
		if (state.lastContentFingerprint === fingerprint) {
			return { status: "skipped", summary: "Already up to date with your latest learning history." };
		}
		if (state.lastRunAt) {
			const elapsedMinutes = (Date.now() - Date.parse(state.lastRunAt)) / 60_000;
			if (elapsedMinutes < settings.curatorCooldownMinutes) {
				return { status: "skipped", summary: "Recently refreshed — waiting for cooldown." };
			}
		}
	}

	curatorInFlight = true;
	try {
		// Execute LLM call OUTSIDE the serial store queue so concurrent chat turns & adjustments never stall.
		const engine = options.engine ?? resolveConfiguredRoleEngine("memoryCurator", { background: !options.force });
		const diff = await runMemoryCurator({
			engine,
			competencies: stores.learnerStore.listCompetencies(),
			evidence,
			watchpoints,
			observations: stores.learnerStore.listObservations(),
			signal: options.signal,
		});
		return await enqueueLearnerWork(() => {
			const applied = applyCuratorDiff(diff);
			reconcileWatchpointsSync();
			const nextFingerprint = computeCuratorFingerprint(
				stores.learnerStore.readEvidence(),
				stores.learnerStore.listWatchpoints(),
			);
			stores.learnerStore.writeCuratorState({
				lastRunAt: new Date().toISOString(),
				lastContentFingerprint: nextFingerprint,
				lastStatus: "ok",
				lastSummary: diff.summary,
			});
			emit("learner-memory-changed", {});
			return { status: "ok" as const, summary: diff.summary, ...applied };
		});
	} catch (err) {
		const msg = err instanceof Error ? err.message : String(err);
		await enqueueLearnerWork(() => {
			const latestState = stores.learnerStore.readCuratorState();
			stores.learnerStore.writeCuratorState({
				...latestState,
				lastRunAt: new Date().toISOString(),
				lastStatus: "error",
				lastError: msg,
			});
		});
		return { status: "error", summary: msg };
	} finally {
		curatorInFlight = false;
	}
}

function checkLazyCuratorEligible(minEvidenceCount: number): boolean {
	if (curatorInFlight) return false;
	const settings = effectiveSettings().learner;
	if (!settings.curatorEnabled) return false;
	const evidence = stores.learnerStore.readEvidence();
	if (evidence.filter((e) => !isEvidenceExcluded(e)).length < minEvidenceCount) return false;
	const watchpoints = stores.learnerStore.listWatchpoints();
	const state = stores.learnerStore.readCuratorState();
	const fingerprint = computeCuratorFingerprint(evidence, watchpoints);
	if (state.lastContentFingerprint === fingerprint) return false;
	if (state.lastRunAt) {
		const elapsedMinutes = (Date.now() - Date.parse(state.lastRunAt)) / 60_000;
		if (elapsedMinutes < settings.curatorCooldownMinutes) return false;
	}
	try {
		resolveConfiguredRoleEngine("memoryCurator", { background: true });
	} catch {
		return false;
	}
	return true;
}

/**
 * Debounced idle lazy curator scheduler wired at chat turn settlement.
 * Never fires synchronously mid-session or on a single isolated quiz answer:
 * waits for an idle quiet window (`idleMs`, default 90s), requires at least
 * `minEvidenceCount` (default 3) active evidence entries, respects `curatorEnabled`,
 * `curatorCooldownMinutes`, and content fingerprint, and unrefs its timer so
 * Node/test processes never hang.
 */
export function scheduleLazyMemoryCurator(options?: {
	idleMs?: number;
	minEvidenceCount?: number;
	engine?: PiEngine;
}): boolean {
	try {
		const minEvidenceCount = options?.minEvidenceCount ?? MIN_ACTIVE_EVIDENCE_FOR_LAZY_CURATOR;
		const idleMs = Math.max(0, options?.idleMs ?? DEFAULT_LAZY_CURATOR_IDLE_MS);
		if (!options?.engine && !checkLazyCuratorEligible(minEvidenceCount)) {
			cancelPendingLazyMemoryCurator();
			return false;
		}
		if (options?.engine) {
			if (curatorInFlight) return false;
			const settings = effectiveSettings().learner;
			if (!settings.curatorEnabled) return false;
			const evidence = stores.learnerStore.readEvidence();
			if (evidence.filter((e) => !isEvidenceExcluded(e)).length < minEvidenceCount) return false;
			const watchpoints = stores.learnerStore.listWatchpoints();
			const state = stores.learnerStore.readCuratorState();
			if (state.lastContentFingerprint === computeCuratorFingerprint(evidence, watchpoints)) return false;
			if (state.lastRunAt && (Date.now() - Date.parse(state.lastRunAt)) / 60_000 < settings.curatorCooldownMinutes) {
				return false;
			}
		}

		cancelPendingLazyMemoryCurator();
		lazyCuratorTimer = setTimeout(() => {
			lazyCuratorTimer = null;
			if (!options?.engine && !checkLazyCuratorEligible(minEvidenceCount)) return;
			void runMemoryCuratorNow({ force: false, ...(options?.engine ? { engine: options.engine } : {}) }).catch(() => {});
		}, idleMs);
		lazyCuratorTimer.unref?.();
		return true;
	} catch {
		return false;
	}
}

/** Build the silent-diagnostic system-prompt addendum for a chat session (null if Fresh Practice or no memory). */
export function buildTutorMemoryBriefForChat(chat: ChatRecord): string | null {
	if (chat.learningContext?.memoryDisabled) return null;
	const snapshot = getLearnerMemorySnapshot();
	return buildTutorMemoryBrief({
		competencies: snapshot.competencies,
		watchpoints: snapshot.watchpoints,
		observations: snapshot.observations,
		learningContext: chat.learningContext,
		sessionTitle: chat.title,
	});
}

/** Build the spoiler-safe right-hand Session Side Panel data for one chat session. */
export function getSessionMemoryPanel(chatId: string): SessionMemoryPanelView | null {
	const chat = stores.chatStore.getChat(chatId);
	if (!chat) return null;
	const snapshot = getLearnerMemorySnapshot();
	const hasConcludedProblem = chat.messages.some(
		(m) =>
			m.role === "assistant" &&
			Array.isArray(m.content) &&
			m.content.some(
				(p) =>
					p &&
					typeof p === "object" &&
					(p as { type?: string }).type === "toolCall" &&
					(p as { name?: string }).name === "conclude",
			),
	);
	return buildSessionPanelView({
		chatId,
		learningContext: chat.learningContext,
		activeProblem: activeProblemOf(chat.messages) !== null,
		hasConcludedProblem,
		competencies: snapshot.competencies,
		watchpoints: snapshot.watchpoints,
		evidence: snapshot.evidence,
	});
}

export function updateWatchpointStatus(watchpointId: string, status: Watchpoint["status"]): Watchpoint | null {
	const list = stores.learnerStore.listWatchpoints();
	const target = list.find((w) => w.id === watchpointId);
	if (!target) return null;
	target.status = status;
	target.updatedAt = new Date().toISOString();
	if (status === "resolved") target.resolvedAt = target.updatedAt;
	stores.learnerStore.saveWatchpoints(list);
	emit("learner-memory-changed", {});
	return target;
}

export function updateObservation(
	observationId: string,
	patch: { confirm?: boolean; archive?: boolean; statement?: string; falsificationCondition?: string },
): LearnerObservation | null {
	const list = stores.learnerStore.listObservations();
	const target = list.find((o) => o.id === observationId);
	if (!target) return null;
	if (patch.statement && hasForbiddenPsychologizing(patch.statement)) {
		throw new Error("Study notes must describe concrete task or learning patterns, not personality traits or learning styles.");
	}
	const nowIso = new Date().toISOString();
	if (patch.statement !== undefined) target.statement = patch.statement.trim();
	if (patch.falsificationCondition !== undefined) target.falsificationCondition = patch.falsificationCondition.trim();
	if (patch.confirm) {
		target.userConfirmed = true;
		target.status = "confirmed";
		delete target.expiresAt;
	}
	if (patch.archive) {
		target.status = "archived";
		target.archivedReason = "Archived by learner.";
	}
	target.updatedAt = nowIso;
	stores.learnerStore.saveObservations(list);
	emit("learner-memory-changed", {});
	return target;
}
