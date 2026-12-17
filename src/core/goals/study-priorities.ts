/**
 * When the study time does not fit (Module 4) — pure, browser-safe, deterministic.
 *
 * Ranks every topic by exam proximity, past-exam weight and frequency, mastery
 * gap and the worth of its material, then proposes concrete options per subject
 * (leave out low-weight topics, condense lessons into short reviews, add minutes
 * on specific days) with the minutes each one frees and the coverage each
 * subject would reach. Applying an option only changes calendar settings, so
 * it persists with them and can be undone from the same settings.
 */

import type { MaterialWorth } from "../contracts/goals.ts";
import type { MasteryStatus } from "../contracts/learner.ts";
import { examUrgencyBonus } from "../learner/recommendations.ts";
import { type AdaptivePlan, type MissedSession, adaptivePlan } from "./adaptive-schedule.ts";
import type { CalendarNextStep } from "./study-planner.ts";
import {
	type StudyCalendarSettings, scheduleOptionsFor, subjectPlan, withDateMinutes, withSubjectPlan,
} from "./study-calendar.ts";
import {
	type CalendarTask, type DocumentSummary, type StudyTopic, SHORT_REVIEW_MINUTES, dayCapacity, examPriority,
	isHighExamWeight, isTopicLeftOut, plannedTasksForTopic, scheduleStudy, shiftDay,
} from "./study-planner.ts";

export const CALENDAR_HORIZON_DAYS = 366;
/** The most minutes the add-time option puts on one day. */
export const MAX_EXTRA_MINUTES_PER_DAY = 120;
/** Days considered for extra time when a subject has no exam date. */
const UNDATED_WINDOW_DAYS = 14;

export type CalendarPlanInput = {
	topics: readonly StudyTopic[];
	/** Today (YYYY-MM-DD): the first planned day. */
	start: string;
	settings: StudyCalendarSettings;
	/** Material ratings, used to weigh topics by the worth of their files. */
	documents?: readonly Pick<DocumentSummary, "id" | "worth">[];
	horizon?: number;
	/** Module 5: plan final reviews and mock exams before each exam. Off by default for the bare planner. */
	examPrep?: boolean;
	/** Flashcards due now (read-only Flashcards summary, FSRS): pointed to from final reviews, never rescheduled. */
	flashcardsDue?: number;
	/** The recommendation snapshot's next step (calendarNextStep): it goes first today when it fits. */
	nextStep?: CalendarNextStep | null;
	/**
	 * Flexible plan: a session planned for a past day and not done is not debt. It is not reported as missed
	 * nor pushed ahead of everything else; its topic simply keeps the priority its mastery and exam weight give it.
	 */
	flexible?: boolean;
};

const adaptiveCache = new WeakMap<CalendarPlanInput, AdaptivePlan>();
/**
 * Everything the scheduler is told for this input: the learner's plan choices (scheduleOptionsFor) plus
 * adaptive scheduling (session outcomes, missed sessions, exam run-up). Cached per input object.
 */
export function calendarPlan(input: CalendarPlanInput): AdaptivePlan {
	const cached = adaptiveCache.get(input);
	if (cached) return cached;
	const plan = adaptivePlan({ topics: input.topics, start: input.start, weekly: input.settings.weekly, state: input.settings,
		base: scheduleOptionsFor(input.settings), examPrep: input.examPrep, flashcardsDue: input.flashcardsDue, nextStep: input.nextStep });
	const result: AdaptivePlan = input.flexible ? { ...plan, options: withoutMissed(plan.options), missed: [] } : plan;
	adaptiveCache.set(input, result);
	return result;
}

function withoutMissed(options: AdaptivePlan["options"]): AdaptivePlan["options"] {
	const { missed: _missed, ...rest } = options;
	return rest;
}

/**
 * Runs the scheduler with everything the settings say: availability, per-date minutes, subject choices,
 * checkmarks and session evidence. Scheduling starts today; what was planned for past days and not done
 * comes back as missed sessions, scheduled first.
 */
export function scheduleCalendar(input: CalendarPlanInput) {
	const { settings, start } = input;
	const plan = calendarPlan(input);
	const used = [...plan.completed.values()].filter(d => d.date === start).reduce((sum, d) => sum + d.minutes, 0);
	const result = scheduleStudy([...input.topics], start, settings.weekly, new Set(plan.completed.keys()), input.horizon ?? CALENDAR_HORIZON_DAYS,
		used, new Set(settings.daysOff), new Map([...plan.completed].map(([id, d]) => [id, d.date])), plan.options);
	return { ...result, missed: plan.missed, nextStep: nextStepPlacement(input.nextStep, result) };
}

/**
 * Where the app's next step landed. `first` is true when it is the first session today. Otherwise
 * `reason` says why the calendar differs: it is not a calendar session, it is already done, or it does
 * not fit today (minutes, prerequisites, a day off, the exam date).
 */
export type NextStepPlacement = { step: CalendarNextStep; first: boolean; date?: string; reason?: string };

function nextStepPlacement(step: CalendarNextStep | null | undefined, result: ReturnType<typeof scheduleStudy>): NextStepPlacement | undefined {
	if (!step) return undefined;
	const isStep = (t: CalendarTask) => t.topic.goalId === step.goalId && (step.mode === "mock_exam" ? t.mode === "mock_exam" : t.topic.node.id === step.nodeId);
	if (result.days[0]?.tasks[0] && isStep(result.days[0].tasks[0])) return { step, first: true, date: result.days[0].date };
	const day = result.days.find(d => d.tasks.some(isStep));
	if (day) return { step, first: false, date: day.date, reason: day.date === result.days[0]?.date ? "Another session is due first today." : "It does not fit today's time." };
	if (result.pending.some(isStep)) return { step, first: false, reason: "It does not fit before the exam." };
	return { step, first: false, reason: "It is not pending in the calendar." };
}

export type SubjectCoverage = {
	goalId: string; subject: string; deadline?: string;
	/** Minutes of sessions still to do in the plan (left-out topics excluded). */
	plannedMinutes: number;
	scheduledMinutes: number;
	unscheduledMinutes: number;
	/** Share of the planned minutes that fit before the exam, 0–1. */
	coverage: number;
	topics: number;
	topicsLeftOut: number;
};

const minutesOf = (tasks: readonly CalendarTask[]) => tasks.reduce((sum, t) => sum + t.minutes, 0);

/** Per-subject coverage of a schedule. Subjects are listed by exam date, undated last, then by name. */
export function planCoverage(input: CalendarPlanInput, schedule = scheduleCalendar(input)): SubjectCoverage[] {
	const options = calendarPlan(input).options;
	const scheduled = schedule.days.flatMap(d => d.tasks);
	const byGoal = new Map<string, SubjectCoverage>();
	for (const t of input.topics) {
		const entry = byGoal.get(t.goalId) ?? { goalId: t.goalId, subject: t.subject, ...(t.deadline ? { deadline: t.deadline } : {}),
			plannedMinutes: 0, scheduledMinutes: 0, unscheduledMinutes: 0, coverage: 1, topics: 0, topicsLeftOut: 0 };
		entry.topics++;
		if (isTopicLeftOut(t, options)) entry.topicsLeftOut++;
		byGoal.set(t.goalId, entry);
	}
	for (const t of scheduled) byGoal.get(t.topic.goalId)!.scheduledMinutes += t.minutes;
	for (const t of schedule.pending) byGoal.get(t.topic.goalId)!.unscheduledMinutes += t.minutes;
	for (const entry of byGoal.values()) {
		entry.plannedMinutes = entry.scheduledMinutes + entry.unscheduledMinutes;
		entry.coverage = entry.plannedMinutes ? entry.scheduledMinutes / entry.plannedMinutes : 1;
	}
	return [...byGoal.values()].sort((a, b) => (a.deadline ?? "9999").localeCompare(b.deadline ?? "9999") ||
		a.subject.localeCompare(b.subject) || a.goalId.localeCompare(b.goalId));
}

export type TopicPriority = {
	goalId: string; nodeId: string; subject: string; title: string;
	score: number;
	/** `missed` is present only when the topic has missed sessions. */
	factors: { proximity: number; examWeight: number; masteryGap: number; worth: number; missed?: number };
	/** Plain-English reasons behind the score, most important first. */
	reasons: string[];
	/** Minutes of sessions still to do for this topic. */
	pendingMinutes: number;
	/** Minutes a short review would save (lesson minutes above SHORT_REVIEW_MINUTES), 0 when there is no pending lesson. */
	shortenableMinutes: number;
	unscheduledMinutes: number;
	highExamWeight: boolean;
	/** Another planned topic of the same subject builds on this one. */
	prerequisiteOfPlanned: boolean;
	/** Planned sessions of this topic that were missed and still wait to be done. */
	missedSessions: number;
};

const GAP: Record<MasteryStatus, number> = { untested: 20, watchpoint: 18, with_hints: 12, provisional_independent: 6, consolidated: 0 };
const WORTH: Record<MaterialWorth, number> = { essential: 10, complementary: 5, on_demand: 0, redundant: -5, discarded: -5 };
const WORTH_RANK: MaterialWorth[] = ["essential", "complementary", "on_demand", "redundant", "discarded"];

function daysUntil(from: string, to?: string) {
	return to ? Math.round((Date.parse(to + "T12:00:00Z") - Date.parse(from + "T12:00:00Z")) / 86400000) : null;
}

/**
 * Every planned topic with pending work, most important first. Ties break on
 * subject and node id so the order never depends on input order.
 */
export function rankTopicPriorities(input: CalendarPlanInput, schedule = scheduleCalendar(input)): TopicPriority[] {
	const { options, completed, missed: missedSessions } = calendarPlan(input);
	const worthById = new Map((input.documents ?? []).filter(d => d.worth).map(d => [d.id, d.worth!]));
	const unscheduled = new Map<StudyTopic, number>();
	for (const t of schedule.pending) unscheduled.set(t.topic, (unscheduled.get(t.topic) ?? 0) + t.minutes);
	const planned = input.topics.filter(t => !isTopicLeftOut(t, options));
	const needed = new Set(planned.flatMap(t => t.node.prerequisites.map(p => t.goalId + "\u0000" + p)));
	const out: TopicPriority[] = [];
	for (const t of planned) {
		// The topic's own sessions plus its final reviews: leaving the topic out frees both.
		const pending = [...plannedTasksForTopic(t, options), ...(options.extraTasks ?? []).filter(x => x.topic === t)]
			.filter(task => !completed.has(task.id));
		if (!pending.length) continue;
		const days = daysUntil(input.start, t.deadline);
		const proximity = examUrgencyBonus(days);
		const examWeight = examPriority(t);
		const masteryGap = GAP[t.status] ?? 0;
		const best = t.sources.map(s => worthById.get(s.id)).filter((w): w is MaterialWorth => !!w)
			.sort((a, b) => WORTH_RANK.indexOf(a) - WORTH_RANK.indexOf(b))[0];
		const worth = (best ? WORTH[best] : 0) + (t.node.optional ? -10 : 0);
		const missedHere = missedSessions.filter(m => m.slot.goalId === t.goalId && m.slot.nodeId === t.node.id);
		// Missed work is owed: it ranks a topic up so it is not the first thing a proposal leaves out.
		const missed = Math.min(16, 8 * missedHere.length);
		const reasons: string[] = [];
		if (days !== null && days >= 0) reasons.push(days === 0 ? "Exam today" : `Exam in ${days} day${days === 1 ? "" : "s"}`);
		const s = t.examStats;
		if (s && s.totalSittings > 0) {
			reasons.push(s.exercises ? `${Math.round(s.weight * 100)}% of past exams, in ${s.sittings}/${s.totalSittings} sittings` : "Not seen in past exams");
		} else if (t.exams) reasons.push(`${t.exams} matching exam file${t.exams === 1 ? "" : "s"}`);
		reasons.push(t.status === "untested" ? "Not started" : t.status === "consolidated" ? "Already confident" : "Still needs work");
		if (best) reasons.push(`Best material: ${best.replace("_", " ")}`);
		if (t.node.optional) reasons.push("Optional topic");
		if (missedHere.length) reasons.unshift(`Missed ${missedHere.length === 1 ? "a session" : `${missedHere.length} sessions`} planned for ${missedHere[0]!.date}`);
		const teach = pending.find(task => task.mode === "teach");
		out.push({
			goalId: t.goalId, nodeId: t.node.id, subject: t.subject, title: t.node.title,
			score: proximity + examWeight + masteryGap + worth + missed, factors: { proximity, examWeight, masteryGap, worth, ...(missed ? { missed } : {}) }, reasons,
			pendingMinutes: minutesOf(pending), shortenableMinutes: teach ? Math.max(0, teach.minutes - SHORT_REVIEW_MINUTES) : 0,
			unscheduledMinutes: unscheduled.get(t) ?? 0, highExamWeight: isHighExamWeight(t.examStats),
			prerequisiteOfPlanned: needed.has(t.goalId + "\u0000" + t.node.id), missedSessions: missedHere.length,
		});
	}
	return out.sort((a, b) => b.score - a.score || a.subject.localeCompare(b.subject) || a.goalId.localeCompare(b.goalId) ||
		a.nodeId.localeCompare(b.nodeId));
}

export type PriorityOption = {
	/** Stable id: `${kind}:${goalId}`. */
	id: string;
	kind: "drop_topics" | "shorten_lessons" | "add_time";
	goalId: string; subject: string;
	/** One-line proposal, plain English. */
	title: string;
	detail: string;
	/** Planned minutes removed (drop, shorten) or minutes of study time added (add time). */
	minutes: number;
	nodeIds?: string[];
	/** For add time: the new minutes of each date. */
	dates?: Record<string, number>;
	/** Coverage of every subject if this option is applied. */
	projected: SubjectCoverage[];
};

export type PriorityProposal = {
	coverage: SubjectCoverage[];
	ranking: TopicPriority[];
	options: PriorityOption[];
	/** Minutes of planned sessions that do not fit before their exam. */
	unscheduledMinutes: number;
	/** Missed sessions that could not be rescheduled before their exam: what the options must make room for first. */
	missedUnscheduled: MissedSession[];
};

function plural(n: number, word: string) {
	return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/** Takes items in order until their minutes cover `need`. */
function takeUntil<T>(items: readonly T[], minutes: (item: T) => number, need: number) {
	const out: T[] = [];
	let sum = 0;
	for (const item of items) {
		if (sum >= need) break;
		out.push(item);
		sum += minutes(item);
	}
	return { items: out, minutes: sum };
}

/**
 * Proposes options for each subject whose sessions do not all fit. Options are
 * deterministic for the same input; each lists the minutes it frees and the
 * coverage of every subject once applied. Returns no options when everything fits.
 */
export function proposeStudyPriorities(input: CalendarPlanInput): PriorityProposal {
	const schedule = scheduleCalendar(input);
	const coverage = planCoverage(input, schedule);
	const ranking = rankTopicPriorities(input, schedule);
	const options: PriorityOption[] = [];
	const horizon = input.horizon ?? CALENDAR_HORIZON_DAYS;
	const daysOff = new Set(input.settings.daysOff);
	const project = (settings: StudyCalendarSettings) => planCoverage({ ...input, settings });
	for (const subject of coverage) {
		const deficit = subject.unscheduledMinutes;
		if (deficit <= 0 || !subjectPlan(input.settings, subject.goalId).included) continue;
		// Lowest priority first: the topics the learner can best afford to lose or condense.
		const own = ranking.filter(r => r.goalId === subject.goalId).reverse();
		const name = subject.subject;

		const droppable = own.filter(r => !r.highExamWeight && !r.prerequisiteOfPlanned && !r.missedSessions);
		const drop = takeUntil(droppable, r => r.pendingMinutes, deficit);
		if (drop.items.length) {
			const option = { kind: "drop_topics" as const, goalId: subject.goalId, nodeIds: drop.items.map(r => r.nodeId) };
			options.push({ id: "drop_topics:" + subject.goalId, ...option, subject: name,
				title: `Leave out ${plural(drop.items.length, "low-weight topic")} of ${name}`,
				detail: drop.items.map(r => r.title).join(", "), minutes: drop.minutes,
				projected: project(applyPriorityOption(input.settings, option)) });
		}

		const shortenable = own.filter(r => r.shortenableMinutes > 0);
		const shorten = takeUntil(shortenable, r => r.shortenableMinutes, deficit);
		if (shorten.items.length) {
			const option = { kind: "shorten_lessons" as const, goalId: subject.goalId, nodeIds: shorten.items.map(r => r.nodeId) };
			options.push({ id: "shorten_lessons:" + subject.goalId, ...option, subject: name,
				title: `Turn ${plural(shorten.items.length, "lesson")} of ${name} into ${SHORT_REVIEW_MINUTES}-minute reviews`,
				detail: shorten.items.map(r => r.title).join(", "), minutes: shorten.minutes,
				projected: project(applyPriorityOption(input.settings, option)) });
		}

		const last = subject.deadline ? Math.min(horizon, daysUntil(input.start, subject.deadline)!) : Math.min(horizon, UNDATED_WINDOW_DAYS);
		const open = Array.from({ length: Math.max(0, last) }, (_, i) => shiftDay(input.start, i)).filter(d => !daysOff.has(d));
		if (open.length) {
			const extra = Math.min(MAX_EXTRA_MINUTES_PER_DAY, Math.ceil(deficit / open.length / 5) * 5);
			const dates: Record<string, number> = {};
			let added = 0;
			for (const date of open) {
				const now = dayCapacity(date, input.settings.weekly, daysOff, input.settings.dateMinutes);
				const next = Math.min(1440, now + extra);
				if (next > now) { dates[date] = next; added += next - now; }
			}
			if (added > 0) {
				const option = { kind: "add_time" as const, goalId: subject.goalId, dates };
				const span = Object.keys(dates);
				options.push({ id: "add_time:" + subject.goalId, ...option, subject: name,
					title: `Add ${extra} min on ${plural(span.length, "day")} before the ${name} exam`,
					detail: span.length === 1 ? span[0]! : `${span[0]} to ${span.at(-1)}`, minutes: added,
					projected: project(applyPriorityOption(input.settings, option)) });
			}
		}
	}
	const unscheduledIds = new Set(schedule.pending.map(t => t.id));
	return { coverage, ranking, options, unscheduledMinutes: schedule.pending.reduce((sum, t) => sum + t.minutes, 0),
		missedUnscheduled: schedule.missed.filter(m => unscheduledIds.has(m.taskId)) };
}

/** The settings after applying an option. The caller stamps and persists them. */
export function applyPriorityOption(settings: StudyCalendarSettings,
	option: Pick<PriorityOption, "kind" | "goalId" | "nodeIds" | "dates">): StudyCalendarSettings {
	const { goalId } = option;
	switch (option.kind) {
		case "drop_topics": {
			const plan = subjectPlan(settings, goalId);
			return withSubjectPlan(settings, goalId, { droppedNodeIds: [...plan.droppedNodeIds, ...(option.nodeIds ?? [])] });
		}
		case "shorten_lessons": {
			const plan = subjectPlan(settings, goalId);
			return withSubjectPlan(settings, goalId, { shortenedNodeIds: [...plan.shortenedNodeIds, ...(option.nodeIds ?? [])] });
		}
		case "add_time":
			return Object.entries(option.dates ?? {}).reduce((next, [date, minutes]) => withDateMinutes(next, date, minutes), settings);
	}
}
