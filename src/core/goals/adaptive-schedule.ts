/**
 * Adaptive scheduling (Module 5) — pure, browser-safe, deterministic.
 *
 * - Links each calendar task to the real session launched for it (a tutoring chat or a mock exam) and
 *   judges it from evidence: the session exists, planned sources were read, and the mastery evidence
 *   (0.9.0 learner memory) recorded in it meets the task's pass criterion.
 * - Keeps a bounded snapshot of what was planned per date, so sessions planned for a past date with no
 *   completion and no evidence are reported as missed and rescheduled first instead of rolling forward.
 * - Turns session outcomes into replanning signals for the planner (follow-ups, longer spacing).
 * - Adds the run-up to each exam: spaced final reviews of every topic and one or two timed mock exams.
 *
 * Mastery itself is never re-derived here, and activity is never proficiency (fail-closed credit):
 * - "passed" needs evidence 0.9.0 already counts as independent (isIndependentUnassistedProof /
 *   isIndependentFreeRecallProof) on the topic's own competencies. Help, multiple-choice-only answers,
 *   manual overrides and answers with no or other targets never pass a task; opening a session or reading
 *   a source is "attempted"; a mock exam score is never mastery.
 * - Completing a task (activity) is kept apart from its result (proficiency): a session with graded work
 *   completes its task even when the result is only "attempted".
 * - No recall intervals are computed here: due retests and reviews come from deriveCompetencyState
 *   (dueState, nextDueAt) and flashcards from the Flashcards plugin's FSRS schedule (read-only summary).
 */

import type { RoadmapNode } from "../contracts/goals.ts";
import {
	effectiveAssessmentOf, isEvidenceExcluded,
	type EvidenceEntry, type MasteryStatus, type PlannedSourceReadStatus,
} from "../contracts/learner.ts";
import type { MockExamSimulation } from "../contracts/exam-sim.ts";
import type { RecommendedAction } from "../contracts/activity.ts";
import { isIndependentFreeRecallProof, isIndependentUnassistedProof } from "../learner/status.ts";
import { isExamTaskMissed } from "../exams-sim/scoring.ts";
import {
	type CalendarNextStep, type CalendarTask, type CalendarTaskKind, type CalendarTaskMode, type ScheduleOptions, type StudyTopic, type TopicPerformance,
	dayCapacity, examPriority, isHighExamWeight, isTopicLeftOut, planKey, planSession, plannedTasksForTopic, shiftDay, topicLanguage,
} from "./study-planner.ts";

// ─── Links between calendar tasks and real sessions ──────────────────────────

/**
 * The result of the session for this task (proficiency), fail-closed:
 * - started: the session exists but nothing happened in it yet.
 * - attempted: the learner worked, but there is no independent evidence that meets the pass criterion
 *   (only reads, help, too few answers, or a mock exam score).
 * - passed: independent evidence (as 0.9.0 counts it) on the topic meets the pass criterion.
 * - not_passed: the evidence misses the criterion (wrong answers, a new weak point, a mastery drop, a
 *   mock exam below half the points). Never credit, so it is safe to say.
 */
export type CalendarLinkOutcome = "started" | "attempted" | "passed" | "not_passed";
export const CALENDAR_LINK_OUTCOMES: readonly CalendarLinkOutcome[] = ["started", "attempted", "passed", "not_passed"];
export const CALENDAR_LINK_OUTCOME_LABELS: Record<CalendarLinkOutcome, string> = {
	started: "Started", attempted: "Attempted", passed: "Passed", not_passed: "Not passed",
};

/** The real session launched for a calendar task. Written by the server only. */
export type CalendarSessionLink = {
	kind: "chat" | "exam_sim";
	/** Chat id or exam simulation id. */
	id: string;
	/** PlannedSession.id of the chat, when the session carried a plan. */
	planId?: string;
	goalId: string;
	/** Roadmap node; absent for mock exams. */
	nodeId?: string;
	mode: CalendarTaskMode;
	taskKind?: CalendarTaskKind;
	/** The learner's local date of the launch (YYYY-MM-DD). */
	date: string;
	launchedAt: string;
	minutes: number;
	subject: string;
	title: string;
	/** The topic's mastery when the session was launched, to detect a drop afterwards. */
	status?: MasteryStatus;
	outcome: CalendarLinkOutcome;
	/** Passed with every graded answer independent. */
	easy?: boolean;
	/** Activity: the session produced graded work (or the mock exam was graded), so the task is done whatever the result. */
	activityDone?: boolean;
	/** Plain-English summary of the evidence behind the outcome. */
	summary?: string;
	/**
	 * Mock exams, once the results are saved to the learning profile: the exam task missed on each topic
	 * (isExamTaskMissed, the same predicate as the exam's own follow-ups). Only misses: a mock score never credits a topic.
	 */
	missedExamTasks?: Record<string, string>;
	checkedAt?: string;
};

/** One session as it was planned for a date. */
export type PlannedSlot = {
	id: string; goalId: string; nodeId?: string; mode: CalendarTaskMode; kind?: CalendarTaskKind;
	minutes: number; subject: string; title: string;
};

export const STUDY_CALENDAR_MAX_LINKS = 500;
export const STUDY_CALENDAR_MAX_HISTORY_DATES = 45;
export const STUDY_CALENDAR_MAX_SLOTS_PER_DATE = 30;
export const STUDY_CALENDAR_MAX_REOPENED = 500;
/** How many days ahead the browser records the plan, so days without a visit still have a plan to compare with. */
export const SNAPSHOT_DAYS_AHEAD = 7;
/** Missed sessions older than this are no longer reported. */
export const MISSED_LOOKBACK_DAYS = 21;
/** How long the server keeps re-checking a link's evidence after launch. */
export const LINK_RECHECK_DAYS = 14;

const MODES: readonly CalendarTaskMode[] = ["teach", "practice", "blind_retest", "refresh_check", "mock_exam"];
const KINDS: readonly CalendarTaskKind[] = ["follow_up", "final_review", "mock_exam"];
const STATUSES: readonly MasteryStatus[] = ["untested", "watchpoint", "with_hints", "provisional_independent", "consolidated"];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ID_RE = /^[A-Za-z0-9_-]{1,200}$/;
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isText = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max;
export function isCalendarDate(value: unknown): value is string {
	if (typeof value !== "string" || !DATE_RE.test(value)) return false;
	const d = new Date(value + "T12:00:00Z");
	return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}
const isStamp = (v: unknown): v is string => typeof v === "string" && v.length <= 40 && !Number.isNaN(Date.parse(v));
const isMinutes = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 1440;
const MAX_TASK_ID = 2000;
const isTaskId = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= MAX_TASK_ID;

/** Validates one stored link. Returns null when the shape is wrong. */
export function parseCalendarLink(raw: unknown): CalendarSessionLink | null {
	if (!isObject(raw)) return null;
	const { kind, id, planId, goalId, nodeId, mode, taskKind, date, launchedAt, minutes, subject, title, status, outcome, easy, activityDone, summary, missedExamTasks, checkedAt } = raw;
	if ((kind !== "chat" && kind !== "exam_sim") || !isText(id, 200) || !id || !ID_RE.test(String(goalId))) return null;
	if (!MODES.includes(mode as CalendarTaskMode) || !isCalendarDate(date) || !isStamp(launchedAt) || !isMinutes(minutes)) return null;
	if (!isText(subject, 300) || !isText(title, 300) || !CALENDAR_LINK_OUTCOMES.includes(outcome as CalendarLinkOutcome)) return null;
	if (planId !== undefined && !isText(planId, 200)) return null;
	if (nodeId !== undefined && (!isText(nodeId, 300) || !nodeId)) return null;
	if (taskKind !== undefined && !KINDS.includes(taskKind as CalendarTaskKind)) return null;
	if (status !== undefined && !STATUSES.includes(status as MasteryStatus)) return null;
	if (easy !== undefined && typeof easy !== "boolean") return null;
	if (activityDone !== undefined && typeof activityDone !== "boolean") return null;
	if (summary !== undefined && !isText(summary, 400)) return null;
	if (checkedAt !== undefined && !isStamp(checkedAt)) return null;
	let missed: Record<string, string> | undefined;
	if (missedExamTasks !== undefined) {
		if (!isObject(missedExamTasks) || Object.keys(missedExamTasks).length > 500) return null;
		missed = {};
		for (const [node, task] of Object.entries(missedExamTasks)) {
			if (!node || node.length > 300 || !isText(task, 200) || !task) return null;
			missed[node] = task;
		}
	}
	return {
		kind, id, ...(planId ? { planId: planId as string } : {}), goalId: goalId as string, ...(nodeId ? { nodeId: nodeId as string } : {}),
		mode: mode as CalendarTaskMode, ...(taskKind ? { taskKind: taskKind as CalendarTaskKind } : {}), date, launchedAt,
		minutes, subject, title, ...(status ? { status: status as MasteryStatus } : {}), outcome: outcome as CalendarLinkOutcome,
		...(easy ? { easy: true } : {}), ...(activityDone ? { activityDone: true } : {}), ...(summary ? { summary: summary as string } : {}),
		...(missed ? { missedExamTasks: missed } : {}),
		...(checkedAt ? { checkedAt: checkedAt as string } : {}),
	};
}

export function parsePlannedSlot(raw: unknown): PlannedSlot | null {
	if (!isObject(raw)) return null;
	const { id, goalId, nodeId, mode, kind, minutes, subject, title } = raw;
	if (!isTaskId(id) || !ID_RE.test(String(goalId)) || !MODES.includes(mode as CalendarTaskMode) || !isMinutes(minutes)) return null;
	if (nodeId !== undefined && (!isText(nodeId, 300) || !nodeId)) return null;
	if (kind !== undefined && !KINDS.includes(kind as CalendarTaskKind)) return null;
	if (!isText(subject, 300) || !isText(title, 300)) return null;
	return { id, goalId: goalId as string, ...(nodeId ? { nodeId: nodeId as string } : {}), mode: mode as CalendarTaskMode,
		...(kind ? { kind: kind as CalendarTaskKind } : {}), minutes, subject, title };
}

export type AdaptiveFieldsParse =
	| { ok: true; links: Record<string, CalendarSessionLink>; history: Record<string, PlannedSlot[]>; reopened: string[] }
	| { ok: false; error: string };

/** Strict validation of the adaptive fields of a calendar record. All are optional. */
export function parseAdaptiveFields(raw: Record<string, unknown>): AdaptiveFieldsParse {
	const fail = (error: string): AdaptiveFieldsParse => ({ ok: false, error });
	const { links = {}, history = {}, reopened = [] } = raw;
	if (!isObject(links) || Object.keys(links).length > STUDY_CALENDAR_MAX_LINKS) return fail(`links must map at most ${STUDY_CALENDAR_MAX_LINKS} task ids to sessions`);
	const outLinks: Record<string, CalendarSessionLink> = {};
	for (const [taskId, value] of Object.entries(links)) {
		const link = isTaskId(taskId) ? parseCalendarLink(value) : null;
		if (!link) return fail("each link needs a session kind and id, a goal, a mode, a date, minutes, a subject, a title and an outcome");
		outLinks[taskId] = link;
	}
	if (!isObject(history) || Object.keys(history).length > STUDY_CALENDAR_MAX_HISTORY_DATES) return fail(`history must map at most ${STUDY_CALENDAR_MAX_HISTORY_DATES} dates to planned sessions`);
	const outHistory: Record<string, PlannedSlot[]> = {};
	for (const date of Object.keys(history).sort()) {
		const slots = history[date];
		if (!isCalendarDate(date) || !Array.isArray(slots) || slots.length > STUDY_CALENDAR_MAX_SLOTS_PER_DATE) {
			return fail(`history.${date} must list at most ${STUDY_CALENDAR_MAX_SLOTS_PER_DATE} planned sessions`);
		}
		const parsed = slots.map(parsePlannedSlot);
		if (parsed.some(s => !s)) return fail(`history.${date} has an invalid planned session`);
		outHistory[date] = parsed as PlannedSlot[];
	}
	if (!Array.isArray(reopened) || reopened.length > STUDY_CALENDAR_MAX_REOPENED || !reopened.every(isTaskId)) {
		return fail(`reopened must list at most ${STUDY_CALENDAR_MAX_REOPENED} task ids`);
	}
	return { ok: true, links: outLinks, history: outHistory, reopened: [...new Set(reopened as string[])] };
}

/** Keeps the newest links when there are more than the record holds. */
export function pruneLinks(links: Record<string, CalendarSessionLink>): Record<string, CalendarSessionLink> {
	const entries = Object.entries(links);
	if (entries.length <= STUDY_CALENDAR_MAX_LINKS) return links;
	return Object.fromEntries(entries.sort(([, a], [, b]) => b.launchedAt.localeCompare(a.launchedAt)).slice(0, STUDY_CALENDAR_MAX_LINKS));
}

/** Keeps the latest dates of the plan history. */
export function pruneHistory(history: Record<string, PlannedSlot[]>): Record<string, PlannedSlot[]> {
	const dates = Object.keys(history).sort().slice(-STUDY_CALENDAR_MAX_HISTORY_DATES);
	return Object.fromEntries(dates.map(d => [d, history[d]!.slice(0, STUDY_CALENDAR_MAX_SLOTS_PER_DATE)]));
}

/** The record of what is planned, as the browser sends it for a date. */
export function slotOf(task: CalendarTask): PlannedSlot {
	return { id: task.id, goalId: task.topic.goalId, ...(task.mode === "mock_exam" ? {} : { nodeId: task.topic.node.id }), mode: task.mode,
		...(task.kind ? { kind: task.kind } : {}), minutes: task.minutes, subject: task.topic.subject.slice(0, 300), title: task.topic.node.title.slice(0, 300) };
}

/**
 * Merges a plan snapshot into the history. Dates before `today` are frozen: what was planned for a past
 * day is never rewritten, so a change of availability today cannot erase a missed session. Dates from
 * today on are replaced, but sessions already completed or launched on that date are kept.
 */
export function mergePlanSnapshot(history: Readonly<Record<string, PlannedSlot[]>>, today: string, days: Readonly<Record<string, PlannedSlot[]>>,
	keep: (slot: PlannedSlot) => boolean): Record<string, PlannedSlot[]> {
	const next: Record<string, PlannedSlot[]> = { ...history };
	for (const [date, slots] of Object.entries(days)) {
		if (date < today) continue;
		const kept = (history[date] ?? []).filter(s => keep(s) && !slots.some(n => n.id === s.id));
		const merged = [...kept, ...slots].slice(0, STUDY_CALENDAR_MAX_SLOTS_PER_DATE);
		if (merged.length) next[date] = merged;
		else delete next[date];
	}
	return pruneHistory(next);
}

// ─── Judging a session from its evidence ─────────────────────────────────────

/**
 * `outcome` is the result (proficiency, fail-closed). `activityDone` is attendance: the session produced
 * graded work, which completes the calendar task whatever the result.
 */
export type SessionAssessment = { outcome: CalendarLinkOutcome; easy: boolean; activityDone: boolean; summary: string };

/** Everything recorded for one tutoring session launched from the calendar. */
export type ChatSessionEvidence = {
	mode: CalendarTaskMode;
	/** The chat still exists, and how many learner messages it has. */
	chat: { exists: boolean; messageCount: number };
	/** Read status of the planned sources (PlannedSession.readStatus). Reading is activity, never credit. */
	readStatus?: readonly PlannedSourceReadStatus[];
	/** Evidence entries recorded in this chat since the launch. */
	evidence: readonly EvidenceEntry[];
	/**
	 * The topic's competencies (canonical ids). An answer counts toward a pass only when it targets one of
	 * them; answers with no target or other targets are ambiguous and get no credit. When the topic has no
	 * linked competencies nothing can pass.
	 */
	targetCompetencyIds: readonly string[];
	/** Watchpoints opened on the topic's competencies since the launch. */
	newWatchpoints: number;
	/** Topic mastery at launch and now (nodeMasteryStatus). */
	statusBefore?: MasteryStatus;
	statusAfter?: MasteryStatus;
};

const RANK: Record<MasteryStatus, number> = { untested: -1, watchpoint: 0, with_hints: 1, provisional_independent: 2, consolidated: 3 };
const GRADED = new Set(["solved", "solved_with_hints", "partial", "incorrect", "surrendered"]);

/** Whether the topic's mastery fell below where it was at launch. Starting from untested is never a drop. */
export function masteryDropped(before?: MasteryStatus, after?: MasteryStatus) {
	return !!before && !!after && before !== "untested" && RANK[after] < RANK[before];
}

function plural(n: number, word: string) {
	return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/** Independent as 0.9.0 counts it: an unassisted R0 proof, or an independent free-recall explanation. */
export function isIndependentEvidence(entry: EvidenceEntry) {
	return isIndependentUnassistedProof(entry) || isIndependentFreeRecallProof(entry);
}

/**
 * Judges a tutoring session against its task's pass criterion (study-planner planSession), fail-closed:
 * only independent answers on the topic's competencies can make it "passed".
 * - teach / refresh_check (incl. final reviews): at least 2 independent answers and 2 of every 3 graded answers.
 * - practice (incl. follow-ups): one exercise solved independently.
 * - blind_retest: solved independently and nothing wrong or assisted.
 * "not_passed" when answers are mostly wrong, a blind retest needed help, a weak point was opened on the
 * topic or its mastery fell. Anything else, including correct answers with help, is "attempted".
 */
export function assessChatSession(input: ChatSessionEvidence): SessionAssessment {
	const reads = (input.readStatus ?? []).filter(r => r.state === "read" || r.state === "partial").length;
	const planned = input.readStatus?.length ?? 0;
	const targets = new Set(input.targetCompetencyIds);
	const graded = input.evidence.filter(e => !isEvidenceExcluded(e) && !e.isDiagnostic)
		.map(e => ({ entry: e, outcome: effectiveAssessmentOf(e).assessment.outcome }))
		.filter(g => GRADED.has(g.outcome));
	const onTopic = (e: EvidenceEntry) => e.competencyIds.length > 0 && e.competencyIds.every(id => targets.has(id));
	const correct = graded.filter(g => g.outcome === "solved" || g.outcome === "solved_with_hints");
	const independent = graded.filter(g => onTopic(g.entry) && isIndependentEvidence(g.entry));
	const wrong = graded.filter(g => g.outcome === "incorrect" || g.outcome === "surrendered");
	const parts = [
		graded.length ? `${correct.length} of ${plural(graded.length, "graded answer")} correct, ${independent.length} independent` : "",
		planned ? `${reads} of ${plural(planned, "planned source")} read` : "",
	];
	const dropped = masteryDropped(input.statusBefore, input.statusAfter);
	if (input.newWatchpoints > 0) parts.push(`${plural(input.newWatchpoints, "new weak point")} recorded`);
	if (dropped) parts.push(`mastery fell to ${input.statusAfter!.replaceAll("_", " ")}`);
	const activityDone = graded.length > 0;
	const done = (outcome: CalendarLinkOutcome, easy = false) => ({ outcome, easy, activityDone, summary: parts.filter(Boolean).join(" · ") });
	if (input.newWatchpoints > 0 || dropped) return done("not_passed");
	const majority = independent.length >= 2 && independent.length * 3 >= graded.length * 2;
	const mostlyWrong = (graded.length >= 3 && wrong.length * 3 > graded.length) || (graded.length >= 2 && !correct.length);
	const easy = graded.length > 0 && independent.length === graded.length;
	switch (input.mode) {
		case "teach":
		case "refresh_check":
			if (majority) return done("passed", easy);
			if (mostlyWrong) return done("not_passed");
			break;
		case "practice":
			if (independent.length) return done("passed", easy);
			if (wrong.length && !correct.length) return done("not_passed");
			break;
		case "blind_retest":
			// "Without hints" is the criterion itself: help or a wrong answer fails the check (and earns no credit).
			if (independent.length && !wrong.length && independent.length === graded.length) return done("passed", true);
			if (graded.length) return done("not_passed");
			break;
		case "mock_exam":
			break;
	}
	if (!input.chat.exists && !graded.length) return { outcome: "started", easy: false, activityDone: false, summary: "The session was deleted" };
	const worked = input.chat.messageCount > 0 || reads > 0 || graded.length > 0;
	const summary = parts.filter(Boolean).join(" · ") || (worked ? "No graded answers yet" : "Not started yet");
	return { outcome: worked ? "attempted" : "started", easy: false, activityDone, summary: correct.length > independent.length && !independent.length
		? `${summary} · help was used, so it does not count as independent` : summary };
}

/**
 * A mock exam is practice under exam conditions, never mastery: graded, it completes its task (activity)
 * as "attempted", or "not_passed" below half the points. Once its results are saved to the learning
 * profile (commitExamSimulationToMemory), the exam tasks it missed (isExamTaskMissed, the predicate of the
 * exam's own follow-ups) are reported per roadmap topic so the plan adds follow-ups.
 */
export function assessMockExam(sim: MockExamSimulation | null): SessionAssessment & { missedExamTasks?: Record<string, string> } {
	if (!sim) return { outcome: "started", easy: false, activityDone: false, summary: "The mock exam was deleted" };
	const untouched = sim.status === "in_progress" && !sim.elapsedSeconds && !sim.goodNotesUpload &&
		Object.values(sim.answers ?? {}).every(a => !a.text.trim() && !a.attachmentIds.length);
	if (sim.status === "draft" || untouched) return { outcome: "started", easy: false, activityDone: false, summary: "Not started yet" };
	const grading = sim.grading;
	if (sim.status !== "graded" || !grading || grading.totalMaxPoints <= 0) {
		return { outcome: "attempted", easy: false, activityDone: false, summary: sim.status === "submitted" ? "Submitted, waiting for grading" : "In progress" };
	}
	const ratio = grading.totalAwardedPoints / grading.totalMaxPoints;
	const committed = !!grading.committedToMemoryAt;
	const summary = `Scored ${Math.round(ratio * 100)}%` + (committed ? " · results saved to your learning profile"
		: " · save the results to your learning profile so the plan adapts");
	const missed: Record<string, string> = {};
	if (committed) {
		for (const result of grading.taskResults) {
			const task = sim.tasks.find(t => t.id === result.taskId);
			if (task?.roadmapNodeId && !missed[task.roadmapNodeId] && isExamTaskMissed(sim, task, result)) missed[task.roadmapNodeId] = task.id;
		}
	}
	return { outcome: ratio < 0.5 ? "not_passed" : "attempted", easy: false, activityDone: true, summary,
		...(Object.keys(missed).length ? { missedExamTasks: Object.fromEntries(Object.entries(missed).sort(([a], [b]) => a.localeCompare(b))) } : {}) };
}

// ─── From links and history to planning signals ──────────────────────────────

/** The calendar state the adaptive helpers read. */
export type AdaptiveState = {
	done: Readonly<Record<string, { date: string; minutes: number }>>;
	links?: Readonly<Record<string, CalendarSessionLink>>;
	history?: Readonly<Record<string, readonly PlannedSlot[]>>;
	reopened?: readonly string[];
	daysOff?: readonly string[];
};

export const isFinalOutcome = (o: CalendarLinkOutcome) => o === "passed" || o === "not_passed";

/** How a task counts as completed (activity): a checkmark by the learner, or graded work in its session. */
export type TaskCompletion = { date: string; minutes: number; by: "learner" | "session"; outcome?: CalendarLinkOutcome };

/**
 * Completed tasks: the learner's checkmarks (an override) plus tasks whose linked session produced graded
 * work or a judged result, unless the learner reopened them. Opening a session or only reading does not
 * complete a task. Completion is activity; `outcome` carries the separate result.
 */
export function completedTasks(state: AdaptiveState): Map<string, TaskCompletion> {
	const out = new Map<string, TaskCompletion>();
	const reopened = new Set(state.reopened ?? []);
	for (const [id, link] of Object.entries(state.links ?? {})) {
		if ((link.activityDone || isFinalOutcome(link.outcome)) && !reopened.has(id)) {
			out.set(id, { date: link.date, minutes: link.minutes, by: "session", outcome: link.outcome });
		}
	}
	for (const [id, d] of Object.entries(state.done)) out.set(id, { date: d.date, minutes: d.minutes, by: "learner" });
	return out;
}

/**
 * The latest judged session of each topic (planKey), from tutoring sessions and from the exam tasks a
 * saved mock exam missed. Reopened tasks still count: reopening is about the checkmark, the evidence stays.
 */
export function topicPerformance(links: Readonly<Record<string, CalendarSessionLink>> = {}): Map<string, TopicPerformance> {
	const latest = new Map<string, TopicPerformance & { at: string }>();
	const offer = (key: string, perf: TopicPerformance, at: string) => {
		const prev = latest.get(key);
		if (!prev || at > prev.at) latest.set(key, { ...perf, at });
	};
	for (const [taskId, link] of Object.entries(links)) {
		const at = link.checkedAt ?? link.launchedAt;
		if (link.kind === "chat" && link.nodeId && isFinalOutcome(link.outcome)) {
			offer(planKey(link.goalId, link.nodeId), { outcome: link.outcome as "passed" | "not_passed", easy: !!link.easy, date: link.date,
				mode: link.mode, taskId, ...(link.summary ? { summary: link.summary } : {}) }, at);
		}
		for (const [nodeId, examTaskId] of Object.entries(link.missedExamTasks ?? {})) {
			offer(planKey(link.goalId, nodeId), { outcome: "not_passed", easy: false, date: link.date, mode: "mock_exam", taskId,
				summary: "missed in the mock exam", examFollowUp: { simId: link.id, examTaskId } }, at);
		}
	}
	return new Map([...latest].map(([k, { at: _at, ...perf }]) => [k, perf]));
}

export type MissedSession = {
	/** The date the session was planned for. */
	date: string;
	slot: PlannedSlot;
	/** The pending task that makes up for it. */
	taskId: string;
};

/**
 * Sessions planned for a past date (from the history snapshot) that were not done: no checkmark, no
 * session launched for them, no new evidence on the topic since that date, and the day was not taken
 * off afterwards. Each maps to the pending task that makes up for it (the same task, or the topic's
 * session of the same mode when evidence elsewhere renamed it). Sessions no longer needed are dropped.
 *
 * Mock exams launched from the exam workspace instead of the calendar carry their own follow-ups there
 * (isExamTaskMissed); this only covers what the calendar itself planned.
 */
export function detectMissedSessions(state: AdaptiveState, today: string, topics: readonly StudyTopic[],
	planned: readonly CalendarTask[], completed: ReadonlyMap<string, unknown> = completedTasks(state)): MissedSession[] {
	const from = shiftDay(today, -MISSED_LOOKBACK_DAYS);
	const off = new Set(state.daysOff ?? []);
	const byKey = new Map(topics.map(t => [planKey(t.goalId, t.node.id), t]));
	const out: MissedSession[] = [];
	const claimed = new Set<string>();
	for (const date of Object.keys(state.history ?? {}).sort()) {
		if (date >= today || date < from || off.has(date)) continue;
		for (const slot of state.history![date]!) {
			if (completed.has(slot.id) || state.links?.[slot.id]) continue;
			if (slot.nodeId) {
				const topic = byKey.get(planKey(slot.goalId, slot.nodeId));
				if (!topic || (topic.evidenceAt && topic.evidenceAt.slice(0, 10) >= date)) continue;
			}
			const match = planned.find(t => t.id === slot.id) ?? planned.find(t => t.topic.goalId === slot.goalId && t.mode === slot.mode &&
				t.kind === slot.kind && (slot.nodeId ? t.topic.node.id === slot.nodeId : t.mode === "mock_exam") && !claimed.has(t.id));
			if (!match || completed.has(match.id) || claimed.has(match.id)) continue;
			claimed.add(match.id);
			out.push({ date, slot, taskId: match.id });
		}
	}
	return out;
}

// ─── The run-up to each exam ─────────────────────────────────────────────────

/** Days before an exam in which every topic gets a final review. */
export const FINAL_REVIEW_WINDOW_DAYS = 5;
export const MOCK_EXAM_MAX_MINUTES = 90;
export const MOCK_EXAM_MIN_MINUTES = 30;
/** Roadmap node id of the synthetic per-subject topic mock exams belong to. */
export const MOCK_EXAM_NODE_ID = "__mock_exam__";

const WEAK = new Set<MasteryStatus>(["untested", "watchpoint", "with_hints"]);
const daysBetween = (from: string, to: string) => Math.round((Date.parse(to + "T12:00:00Z") - Date.parse(from + "T12:00:00Z")) / 86400000);

export type ExamPrepInput = {
	topics: readonly StudyTopic[];
	start: string;
	weekly: readonly number[];
	daysOff?: ReadonlySet<string>;
	opts?: ScheduleOptions;
	/** Flashcards due now, from the read-only Flashcards summary. */
	flashcardsDue?: number;
};

/** The synthetic topic of a subject's mock exams: no prerequisites, no sources, the subject's exam date. */
export function mockExamTopic(goalId: string, subject: string, deadline: string, minutes: number): StudyTopic {
	const node: RoadmapNode = { id: MOCK_EXAM_NODE_ID, moduleId: "", title: `Mock exam · ${subject}`, description: `A timed mock exam covering every topic of ${subject}.`,
		operators: [], competencyIds: [], prerequisites: [], estimatedMinutes: minutes };
	return { goalId, subject, deadline, node, status: "provisional_independent", due: null, sources: [], exams: 0 };
}

/** How many mock exams fit before an exam, and how long each is. */
export function mockExamPlan(start: string, deadline: string, capacity: (date: string) => number): { count: number; minutes: number } {
	const days = daysBetween(start, deadline);
	if (days < 1) return { count: 0, minutes: 0 };
	const dates = Array.from({ length: days }, (_, i) => shiftDay(start, i));
	const longest = Math.max(0, ...dates.slice(-Math.min(days, 10)).map(capacity));
	const minutes = Math.min(MOCK_EXAM_MAX_MINUTES, Math.floor(longest / 5) * 5);
	if (minutes < MOCK_EXAM_MIN_MINUTES) return { count: 0, minutes: 0 };
	const total = dates.reduce((sum, d) => sum + capacity(d), 0);
	// Two mocks need room for both plus the reviews between them; otherwise one, if it is not half of all the time left.
	const count = days >= 10 && total >= 6 * minutes ? 2 : total >= 2 * minutes ? 1 : 0;
	return { count, minutes };
}

/**
 * Pre-exam sessions for every subject with an exam ahead: a final review of every planned topic in the
 * last FINAL_REVIEW_WINDOW_DAYS days (a second, spaced one for weak or heavily assessed topics), and one
 * or two timed mock exams depending on the time left. Weak and heavily assessed topics get longer reviews;
 * the scheduler orders them by weakness and exam weight. Ids are stable for the same exam date.
 */

/**
 * Pre-exam sessions for every subject with an exam ahead: one final review of every planned topic in the
 * last FINAL_REVIEW_WINDOW_DAYS days, and one or two timed mock exams depending on the time left. Weak and
 * heavily assessed topics get longer reviews and the scheduler puts them first.
 *
 * This is the exam run-up, not a second recall scheduler: a topic whose memory already schedules a
 * review (a refresh check from dueState or nextDueAt) gets no extra one, and a final review never comes
 * before the topic's own nextDueAt. Due flashcards are read from the Flashcards summary (FSRS) and only
 * pointed to. Ids are stable for the same exam date.
 */
export function examPrepTasks(input: ExamPrepInput): CalendarTask[] {
	const { start, weekly, opts = {} } = input;
	const daysOff = input.daysOff ?? new Set<string>();
	const capacity = (date: string) => dayCapacity(date, weekly, daysOff, opts.dateMinutes);
	const goals = new Map<string, StudyTopic[]>();
	for (const t of input.topics) {
		if (!t.deadline || t.deadline <= start || opts.excludedGoals?.has(t.goalId)) continue;
		goals.set(t.goalId, [...(goals.get(t.goalId) ?? []), t]);
	}
	const cards = input.flashcardsDue ?? 0;
	const out: CalendarTask[] = [];
	for (const [goalId, all] of goals) {
		const deadline = all[0]!.deadline!;
		const subject = all[0]!.subject;
		const days = daysBetween(start, deadline);
		const window = Math.min(FINAL_REVIEW_WINDOW_DAYS, days);
		const from = (back: number) => { const d = shiftDay(deadline, -back); return d < start ? start : d; };
		const topics = all.filter(t => !isTopicLeftOut(t, opts))
			.sort((a, b) => (WEAK.has(b.status) ? 1 : 0) - (WEAK.has(a.status) ? 1 : 0) || examPriority(b) - examPriority(a) ||
				a.node.id.localeCompare(b.node.id));
		for (const topic of topics) {
			if (plannedTasksForTopic(topic, opts).some(t => t.mode === "refresh_check")) continue;
			const weak = WEAK.has(topic.status);
			const heavy = isHighExamWeight(topic.examStats);
			const minutes = weak || heavy ? 15 : 10;
			const why = [weak ? "still weak" : "", heavy ? "heavily assessed" : ""].filter(Boolean).join(", ");
			let earliest = from(window);
			if (topic.nextReview && topic.nextReview > earliest && topic.nextReview < deadline) earliest = topic.nextReview;
			const plan = planSession(topic, "refresh_check", minutes);
			const es = topicLanguage(topic) === "es";
			out.push({ id: JSON.stringify(["final_review", goalId, topic.node.id, deadline, 0]), topic, mode: "refresh_check", minutes, stage: 0,
				earliest, kind: "final_review", reason: `Final review before the exam${why ? ` · ${why}` : ""}`,
				...plan, objective: es ? `Repasar ${topic.node.title} antes del examen de ${subject} del ${deadline} y confirmar que aún respondes sin apuntes.`
					: `Review ${topic.node.title} before the ${subject} exam on ${deadline}, then confirm you can still answer without notes.`,
				priorReview: [...(cards ? [es ? `Primero tus flashcards pendientes (${cards} en Flashcards)` : `Your due flashcards first (${cards} due in Flashcards)`] : []),
					...plan.priorReview].slice(0, 4) });
		}
		const mock = mockExamPlan(start, deadline, capacity);
		if (!mock.count) continue;
		const topic = mockExamTopic(goalId, subject, deadline, mock.minutes);
		const backs = mock.count === 2 ? [Math.min(days, 8), Math.min(days, 3)] : [Math.min(days, 4)];
		backs.forEach((back, n) => {
			out.push({ id: JSON.stringify(["mock_exam", goalId, deadline, n]), topic, mode: "mock_exam", minutes: mock.minutes, stage: n,
				earliest: from(back), kind: "mock_exam",
				reason: `Mock exam ${n + 1} of ${mock.count} · timed, all topics · missed tasks become follow-ups`,
				objective: `Sit a timed ${mock.minutes}-minute mock exam of ${subject} covering all topics, under exam conditions.`,
				passCriterion: "Finish it under exam conditions and save the results to your learning profile. A mock exam is practice: it shows what to follow up, it never counts as mastery.",
				priorReview: [], sources: [] });
		});
	}
	return out;
}

// ─── The app's next step ─────────────────────────────────────────────────────

/**
 * Maps the recommendation snapshot's next step (buildRecommendationSnapshot) to something the calendar
 * plans. Returns null for steps that are not calendar sessions: due flashcards (FSRS, in the Flashcards
 * plugin), contrast drills across topics, and generic starter sessions.
 */
export function calendarNextStep(action: RecommendedAction | undefined | null): CalendarNextStep | null {
	if (!action?.goalId) return null;
	if (action.kind === "mock_exam") return { id: action.id, goalId: action.goalId, mode: "mock_exam", title: action.title };
	if (!action.roadmapNodeId) return null;
	if (action.kind === "blind_retest" || action.kind === "refresh_check") {
		return { id: action.id, goalId: action.goalId, nodeId: action.roadmapNodeId, mode: action.kind, title: action.title };
	}
	if (action.kind === "roadmap_node") {
		const intent = action.launch.type === "create_session" ? action.launch.learningContext?.sessionIntent : undefined;
		const mode = intent === "practice" || intent === "blind_retest" || intent === "refresh_check" ? intent : "teach";
		return { id: action.id, goalId: action.goalId, nodeId: action.roadmapNodeId, mode, title: action.title };
	}
	return null;
}

// ─── Putting it together for the scheduler ───────────────────────────────────

export type AdaptivePlan = {
	/** Options to pass to scheduleStudy on top of the learner's plan choices. */
	options: ScheduleOptions;
	completed: Map<string, TaskCompletion>;
	missed: MissedSession[];
};

/**
 * The scheduler options adaptive scheduling adds: replanning from session outcomes, exam run-up sessions
 * (when `examPrep` is on), missed sessions rescheduled first and the app's next step first today.
 */
export function adaptivePlan(input: { topics: readonly StudyTopic[]; start: string; weekly: readonly number[]; state: AdaptiveState;
	base: ScheduleOptions; examPrep?: boolean; flashcardsDue?: number; nextStep?: CalendarNextStep | null }): AdaptivePlan {
	const completed = completedTasks(input.state);
	const performance = topicPerformance(input.state.links);
	const withPerf: ScheduleOptions = { ...input.base, performance };
	const extraTasks = input.examPrep
		? examPrepTasks({ topics: input.topics, start: input.start, weekly: input.weekly, daysOff: new Set(input.state.daysOff ?? []), opts: withPerf,
			flashcardsDue: input.flashcardsDue })
		: [];
	const planned = [...input.topics.flatMap(t => plannedTasksForTopic(t, withPerf)), ...extraTasks].filter(t => !completed.has(t.id));
	const missed = detectMissedSessions(input.state, input.start, input.topics, planned, completed);
	return {
		options: { ...withPerf, extraTasks, missed: new Map(missed.map(m => [m.taskId, m.date])), ...(input.nextStep ? { nextStep: input.nextStep } : {}) },
		completed, missed,
	};
}
