/**
 * M1 Silent-Diagnostic Tutor Context Builder & Spoiler-Safe Session Panel Projection (Zone-3 pure).
 *
 * Enforces strict spoiler protection:
 * - While a practice problem, blind retest, or contrast drill is active (before `conclude`),
 *   NEITHER the tutor prompt's visible leak NOR the Session Side Panel may reveal the targeted
 *   watchpoint, error class, or solution strategy.
 */

import type { LearningGoal } from "../contracts/goals.ts";
import type {
	CompetencyDerivedState,
	CompetencyRecord,
	EvidenceEntry,
	EvidenceOutcome,
	LearnerObservation,
	PracticeRung,
	SessionLearningContext,
	Watchpoint,
} from "../contracts/learner.ts";
import { MASTERY_STATUS_LABELS, DUE_STATE_LABELS, formatRungLabel, effectiveAssessmentOf, hasConfirmedSupport, isEvidenceExcluded } from "../contracts/learner.ts";
import { daysUntilDate } from "../goals/readiness.ts";
import { detectContentLanguage } from "../language.ts";

const PANEL_OUTCOME_LABELS: Record<EvidenceOutcome, string> = {
	solved: "Solved",
	solved_with_hints: "Solved with hints",
	partial: "Partially solved",
	incorrect: "Needs review",
	surrendered: "Needed walkthrough",
	moved_on: "Moved on",
	dismissed: "Skipped",
	ungraded: "Submitted",
};

export function attemptQualification(entry: EvidenceEntry) {
	if (entry.independence === "uncertain") return "Independence unverified";
	if (entry.independence === "automated") return "Automated check only";
	if (entry.independence === "stuck") return "Help requested";
	const { assessment, isManualOverride } = effectiveAssessmentOf(entry);
	if (isManualOverride) return "Unverified correction";
	if (entry.cardAssistedCompetencyIds?.length) return "Card help on some skills";
	// Older assessments can claim no help despite confirmed support.
	if ((!assessment.rung || assessment.rung === "R0") && hasConfirmedSupport(entry, assessment)) return "With hints";
	return undefined;
}

function formatPanelAttemptSummary(outcome: EvidenceOutcome, rung: PracticeRung | null): string {
	if (outcome === "solved") {
		if (rung === null || rung === "R0") return "Solved without help";
		if (rung === "R1") return "Solved with a small nudge";
		return "Solved with hints";
	}
	if (outcome === "solved_with_hints") {
		if (rung === "R2") return "Solved with a hint";
		if (rung === "R1") return "Solved with a small nudge";
		return "Solved with hints";
	}
	const rungText =
		rung === null || rung === "R0"
			? "without help"
			: rung === "R1"
				? "with a small nudge"
				: formatRungLabel(rung).toLowerCase();
	return `${PANEL_OUTCOME_LABELS[outcome]} · ${rungText}`;
}

export interface TutorMemoryBriefInput {
	onField?: (key: string, label: string, value: string) => void;
	competencies: ReadonlyArray<CompetencyRecord & { state: CompetencyDerivedState }>;
	watchpoints: readonly Watchpoint[];
	observations: readonly LearnerObservation[];
	learningContext?: SessionLearningContext;
	sessionTitle?: string;
	/** Linked study plan / exam goal (survives context compaction on every turn). */
	goal?: LearningGoal | null;
	now?: Date;
}

/**
 * Build a concise, silent-diagnostic system-prompt addendum for the tutor / practice agent.
 * When `learningContext.memoryDisabled` ("Fresh Practice") is enabled, learner history is suppressed;
 * neutral Study Plan scope constraints (exam date, excluded topics, permitted aids, current section)
 * are still included if a linked `goal` is provided.
 */
export function buildTutorMemoryBrief(input: TutorMemoryBriefInput): string | null {
	const ctx = input.learningContext;
	const memoryDisabled = ctx?.memoryDisabled === true;
	const goal = input.goal ?? null;
	if (memoryDisabled && !goal) return null;

	const targetCompIds = new Set(ctx?.competencyIds ?? []);
	const hiddenWpIds = new Set(ctx?.hiddenWatchpointIds ?? []);
	const subjectLower = ctx?.subject?.trim().toLowerCase();
	const topicLower = ctx?.topic?.trim().toLowerCase();

	const relevantCompetencies = memoryDisabled
		? []
		: input.competencies
				.filter((c) => {
					if (c.archived || c.mergedIntoId) return false;
					if (targetCompIds.size > 0 && targetCompIds.has(c.id)) return true;
					if (subjectLower && c.subject.toLowerCase() === subjectLower) {
						if (!topicLower) return true;
						return c.topic.toLowerCase().includes(topicLower) || c.title.toLowerCase().includes(topicLower);
					}
					return false;
				})
				.slice(0, 12);

	const relevantCompIdSet = new Set(relevantCompetencies.map((c) => c.id));

	const activeWatchpoints = memoryDisabled
		? []
		: input.watchpoints
				.filter((w) => {
					if (w.status !== "active") return false;
					if (hiddenWpIds.has(w.id)) return true;
					if (w.competencyIds.some((id) => relevantCompIdSet.has(id) || targetCompIds.has(id))) return true;
					if (subjectLower && w.subject.toLowerCase() === subjectLower) return true;
					return false;
				})
				.slice(0, 8);

	const confirmedObs = memoryDisabled
		? []
		: input.observations
				.filter((o) => {
					if (o.status !== "confirmed" || !o.userConfirmed || (o.expiresAt && Date.parse(o.expiresAt) <= (input.now?.getTime() ?? Date.now()))) return false;
					if (o.scope === "general") return true;
					if (o.topic && o.topic.toLowerCase() !== topicLower) return false;
					if (subjectLower && o.subject?.toLowerCase() === subjectLower) return true;
					if (o.competencyIds.some((id) => relevantCompIdSet.has(id) || targetCompIds.has(id))) return true;
					return false;
				})
				.slice(0, 6);

	if (
		!goal &&
		relevantCompetencies.length === 0 &&
		activeWatchpoints.length === 0 &&
		confirmedObs.length === 0 &&
		!ctx?.sessionIntent
	) {
		return null;
	}

	const lines: string[] = [];

	if (goal) {
		const currentNode = ctx?.roadmapNodeId
			? goal.nodes.find((n) => n.id === ctx.roadmapNodeId)
			: undefined;
		const daysLeft = goal.kind === "exam" ? daysUntilDate(goal.examDate, input.now) : null;
		const nodeById = new Map(goal.nodes.map((n) => [n.id, n]));
		const prereqTitles = (currentNode?.prerequisites ?? [])
			.map((pid) => nodeById.get(pid)?.title)
			.filter((t): t is string => Boolean(t));
		const nextTitles = currentNode
			? goal.nodes
					.filter((n) => n.prerequisites.includes(currentNode.id))
					.map((n) => n.title)
					.slice(0, 4)
			: [];

		lines.push("## Study Plan & Exam Scope (Authoritative — Always Honor)");
		lines.push(
			`Goal: ${goal.title} (${goal.subject}${goal.kind === "exam" ? `, exam${goal.examDate ? ` on ${goal.examDate}` : ""}${daysLeft !== null ? ` — ${daysLeft < 0 ? `${Math.abs(daysLeft)}d overdue` : daysLeft === 0 ? "today" : `${daysLeft}d remaining`}` : ""}` : ", self-paced goal"}).`,
		);
		if (currentNode) {
			lines.push(
				`Current plan section: "${currentNode.title}"${currentNode.description ? ` — ${currentNode.description}` : ""}${currentNode.operators.length ? ` | Operators: ${currentNode.operators.join(", ")}` : ""}.`,
			);
			if (prereqTitles.length > 0) {
				lines.push(`Prerequisites in plan: ${prereqTitles.join(", ")}.`);
			}
			if (nextTitles.length > 0) {
				lines.push(`Next dependent sections: ${nextTitles.join(", ")}.`);
			}
		}
		if (goal.scopeContract.includedTopics.length > 0) {
			lines.push(`Included exam scope: ${goal.scopeContract.includedTopics.join(", ")}.`);
		}
		if (goal.scopeContract.excludedTopics.length > 0) {
			lines.push(`EXCLUDED topics (DO NOT teach, probe, or test): ${goal.scopeContract.excludedTopics.join(", ")}.`);
		}
		if (goal.scopeContract.permittedAids.length > 0) {
			lines.push(`Permitted aids: ${goal.scopeContract.permittedAids.join(", ")}.`);
		}
		if (daysLeft !== null && daysLeft <= 7) {
			lines.push("Exam sprint: deadline is close — keep probing brief and focus tightly on exam-relevant gaps.");
		}
	}

	const detectedLang = detectContentLanguage([
		goal?.title,
		goal?.subject,
		...(goal?.scopeContract.includedTopics ?? []),
		...(goal?.scopeContract.excludedTopics ?? []),
		ctx?.subject,
		ctx?.topic,
		input.sessionTitle,
	]);
	if (detectedLang === "de") {
		lines.push("Session language: German (Deutsch) — conduct explanations, probes, hints, and feedback in German unless the learner switches.");
	}

	const hasHistoryOrIntent =
		!memoryDisabled &&
		(relevantCompetencies.length > 0 ||
			activeWatchpoints.length > 0 ||
			confirmedObs.length > 0 ||
			Boolean(ctx?.sessionIntent));

	if (hasHistoryOrIntent) {
		if (lines.length > 0) lines.push("");
		lines.push(
			"## Learner Memory Context (Silent Diagnostic — Do Not Leak During Active Tasks)",
			"Use this verified learning history silently to calibrate difficulty, problem selection, and scaffolding.",
			"CRITICAL SPOILER RULE: While posing or running any problem, Check My Knowledge (blind retest), or Practice Weak Spots (contrast drill), NEVER name the hidden target error pattern, error class, or method before the learner finishes and you conclude the problem. Only explain the diagnostic connection AFTER concluding.",
		);

		if (ctx?.subject || ctx?.topic || ctx?.sessionIntent) {
			lines.push(
				`Session focus: ${[ctx.subject, ctx.topic].filter(Boolean).join(" — ") || input.sessionTitle || "General"}${ctx.sessionIntent ? ` (mode: ${ctx.sessionIntent})` : ""}.`,
			);
		}

		if (ctx?.sessionIntent === "blind_retest") {
			lines.push(
				"BLIND RETEST DIRECTIVE: Pose a fresh, unassisted problem that tests independent recall/execution without giving away which method or mistake is being checked. Start at R0 (no hints). Only reveal the prior pattern after calling conclude.",
			);
		} else if (ctx?.sessionIntent === "contrast_drill") {
			lines.push(
				"CONTRAST DRILL DIRECTIVE: Pose problems that require choosing between commonly confused methods/concepts without labeling which method applies up front. Only explain the discrimination rule after calling conclude.",
			);
		}

		if (relevantCompetencies.length > 0) {
			const hasVerifiedPrior = relevantCompetencies.some(
				(c) =>
					c.state.masteryStatus !== "untested" ||
					c.state.independentProofCount > 0 ||
					c.state.totalEvidenceCount > 0,
			);
			lines.push(
				hasVerifiedPrior
					? "\nPrior-knowledge signal: Verified prior evidence exists below — build on it instead of running a generic baseline questionnaire."
					: "\nPrior-knowledge signal: No verified prior evidence for this topic yet — run a brief, focused probe to find the learner's starting edge.",
			);
			lines.push("Relevant topic status:");
			for (const c of relevantCompetencies) {
				const due = c.state.dueState !== "none" ? `, ${DUE_STATE_LABELS[c.state.dueState]}` : "";
				lines.push(
					// The [id] is the practice problem tool's target vocabulary (A02): ids
					// ride this per-turn prompt segment, so they survive context compaction
					// that drops the graph-context marker from the model-facing history.
					`- [${c.id}] ${c.title} (${c.subject} / ${c.topic}): ${MASTERY_STATUS_LABELS[c.state.masteryStatus]}${due} [unassisted checks: ${c.state.independentProofCount}]`,
				);
				input.onField?.("history.competency."+c.id, "Topic status", lines.at(-1)!);
			}
			lines.push(
				"Practice problem targets: when a problem exercises one of these competencies, pass its [id] in the problem tool's target field. Competency ids and knowledge-map proposition ids are separate namespaces — never substitute one for the other.",
			);
		}

		if (activeWatchpoints.length > 0) {
			lines.push("\nOpen areas to check silently (DO NOT announce before conclusion):");
			for (const w of activeWatchpoints) {
				lines.push(`- ${w.title} (${w.missClass}): ${w.pattern}`);
				input.onField?.("history.watchpoint."+w.id, "Area to check", lines.at(-1)!);
			}
		}

		if (confirmedObs.length > 0) {
			lines.push("\nConfirmed learning notes:");
			for (const o of confirmedObs) {
				lines.push(`- [${o.kind}] ${o.statement}`);
				input.onField?.("history.observation."+o.id, "Study note", lines.at(-1)!);
			}
		}
	}

	return lines.join("\n");
}

export interface SessionPanelItem {
	id: string;
	subject?: string;
	title: string;
	statusLabel: string;
	dueLabel?: string;
	independentProofCount: number;
}

export interface SessionPanelWatchpoint {
	id: string;
	title: string;
	pattern: string;
}

export interface SessionPanelEvidence {
	id: string;
	at: string;
	topic: string;
	outcome: string;
	helpLabel: string;
	summaryLabel: string;
	verdict: string;
	verdictHidden?: boolean;
	excluded: boolean;
}

export interface SessionMemoryPanelView {
	spoilerProtected: boolean;
	memoryDisabled: boolean;
	subject: string;
	topic: string;
	competencies: SessionPanelItem[];
	/** Hidden while spoilerProtected is true so active tasks never leak targeted mistakes. */
	topicsToImprove: SessionPanelWatchpoint[];
	hiddenImproveCount: number;
	recentSessionEvidence: SessionPanelEvidence[];
	activeTutorContextSummary: string[];
}

export function buildSessionPanelView(params: {
	chatId: string;
	learningContext?: SessionLearningContext;
	activeProblem: boolean;
	/** Explicitly `false` when a blind retest / contrast drill has not concluded its first problem yet (pre-problem spoiler protection). */
	hasConcludedProblem?: boolean;
	competencies: ReadonlyArray<CompetencyRecord & { state: CompetencyDerivedState }>;
	watchpoints: readonly Watchpoint[];
	evidence: readonly EvidenceEntry[];
}): SessionMemoryPanelView {
	const ctx = params.learningContext;
	const isHiddenIntent =
		ctx?.sessionIntent === "blind_retest" || ctx?.sessionIntent === "contrast_drill";
	const preProblemHidden = isHiddenIntent && params.hasConcludedProblem === false;
	const spoilerProtected = params.activeProblem || preProblemHidden;
	const targetCompIds = new Set(ctx?.competencyIds ?? []);
	const hiddenWpIds = new Set(ctx?.hiddenWatchpointIds ?? []);
	const subjectLower = ctx?.subject?.trim().toLowerCase();

	const relatedComps = params.competencies.filter((c) => {
		if (c.archived || c.mergedIntoId) return false;
		if (targetCompIds.has(c.id)) return true;
		if (subjectLower && c.subject.toLowerCase() === subjectLower) return true;
		return false;
	});

	const compIdSet = new Set(relatedComps.map((c) => c.id));
	const allActiveWps = params.watchpoints.filter(
		(w) =>
			w.status === "active" &&
			(hiddenWpIds.has(w.id) ||
				w.competencyIds.some((id) => compIdSet.has(id)) ||
				(subjectLower ? w.subject.toLowerCase() === subjectLower : false)),
	);

	const sessionEvidence = params.evidence
		.filter((e) => e.chatId === params.chatId)
		.sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
		.map((e) => {
			const eff = effectiveAssessmentOf(e);
			const hideVerdict = spoilerProtected && !isEvidenceExcluded(e);
			return {
				id: e.id,
				at: e.at,
				topic: e.topic,
				outcome: eff.assessment.outcome,
				helpLabel: attemptQualification(e) ?? formatRungLabel(eff.assessment.rung),
				summaryLabel: attemptQualification(e) ?? formatPanelAttemptSummary(eff.assessment.outcome, eff.assessment.rung),
				verdict: hideVerdict
					? "Feedback notes are paused while you solve this problem so nothing gives the method away."
					: eff.assessment.verdict,
				...(hideVerdict ? { verdictHidden: true } : {}),
				excluded: isEvidenceExcluded(e),
			};
		});

	const activeTutorContextSummary: string[] = [];
	if (ctx?.memoryDisabled) {
		activeTutorContextSummary.push("Fresh Practice is on — saved learning history is paused for this session.");
	} else if (spoilerProtected) {
		activeTutorContextSummary.push("Hidden while you solve the current problem to avoid spoilers.");
	} else {
		if (relatedComps.length > 0) {
			activeTutorContextSummary.push(`Sharing progress for ${relatedComps.length} related topic${relatedComps.length === 1 ? "" : "s"}.`);
		}
		if (allActiveWps.length > 0) {
			activeTutorContextSummary.push(`Watching ${allActiveWps.length} area${allActiveWps.length === 1 ? "" : "s"} to improve.`);
		}
		if (activeTutorContextSummary.length === 0) {
			activeTutorContextSummary.push("No prior learning history attached to this topic yet.");
		}
	}

	return {
		spoilerProtected,
		memoryDisabled: ctx?.memoryDisabled === true,
		subject: ctx?.subject ?? "",
		topic: ctx?.topic ?? "",
		competencies: relatedComps.slice(0, 8).map((c) => ({
			id: c.id,
			subject: c.subject,
			title: c.title,
			statusLabel: MASTERY_STATUS_LABELS[c.state.masteryStatus],
			dueLabel: c.state.dueState !== "none" ? DUE_STATE_LABELS[c.state.dueState] : undefined,
			independentProofCount: c.state.independentProofCount,
		})),
		topicsToImprove: spoilerProtected
			? []
			: allActiveWps.slice(0, 6).map((w) => ({
					id: w.id,
					title: w.title,
					pattern: w.pattern,
				})),
		hiddenImproveCount: spoilerProtected ? allActiveWps.length : 0,
		recentSessionEvidence: sessionEvidence,
		activeTutorContextSummary,
	};
}
