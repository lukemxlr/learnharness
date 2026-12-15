/**
 * Server-built session plans for launches that bring none (topic list, map, Today, dashboard).
 * The plan comes from the same planner as the study calendar (planTopicLaunch over analyzeStudyCourse),
 * so a topic started ahead of schedule gets the same objective, sources and pass criterion. Sources are
 * validated later by launchGoalSession exactly like a calendar plan; nothing here grants access.
 */

import { calendarPlan } from "../core/goals/study-priorities.ts";
import { planTopicLaunch, type CalendarTask, type ScheduleOptions, type TopicTaskMode } from "../core/goals/study-planner.ts";
import { analyzeStudyCourse, type PlannedSessionInput } from "./goals.ts";
import { readStudyCalendar, type CalendarTaskRef } from "./study-calendar.ts";

/** How long a launch waits for the plan before starting without one. */
export const LAUNCH_PLAN_TIMEOUT_MS = 5000;

export type GoalSessionLaunchPlan = {
	plannedSession: PlannedSessionInput;
	/** The calendar task this launch stands for, when the calendar has one pending for this topic and mode. */
	calendarTask?: CalendarTaskRef;
	task: CalendarTask;
};

/** The server's local date (YYYY-MM-DD), the same day key the calendar uses in the learner's time zone. */
export function localDateKey(now = new Date()) {
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** The client body a calendar launch sends, built from a planned task. */
export function plannedSessionInputFor(task: CalendarTask): PlannedSessionInput {
	return {
		objective: task.objective, passCriterion: task.passCriterion, priorReview: task.priorReview,
		...(task.priorReviewTargets?.length ? { priorReviewTargets: task.priorReviewTargets.map(t => ({ item: t.item, nodeId: t.nodeId })) } : {}),
		sources: task.sources.map(s => ({ sourceId: s.id, role: s.role, ...(s.pages?.length ? { pages: s.pages } : {}),
			...(s.exercises?.length ? { exercises: s.exercises } : {}) })),
	};
}

/**
 * Plans a goal session on one topic. Undefined when there is no topic, the mode is not a planner mode
 * (contrast drills), or the course cannot be analysed right now (the goal changed meanwhile).
 */
export async function planGoalSessionLaunch(goalId: string, nodeId: string, mode: string,
	opts: { preferExam?: boolean; signal?: AbortSignal; now?: Date } = {}): Promise<GoalSessionLaunchPlan | undefined> {
	if (mode !== "teach" && mode !== "practice" && mode !== "blind_retest" && mode !== "refresh_check") return undefined;
	const course = await analyzeStudyCourse(goalId, opts.signal);
	const topic = course?.topics.find(t => t.node.id === nodeId);
	if (!course || !topic) return undefined;
	const today = localDateKey(opts.now);
	// The plan never depends on the calendar: its settings (saved or not) only decide whether this launch
	// stands for one of its pending tasks. Any calendar problem leaves the session planned but unlinked.
	let schedule: { options?: ScheduleOptions; done?: ReadonlySet<string> } = {};
	try {
		const { settings } = readStudyCalendar();
		const plan = calendarPlan({ topics: course.topics, start: today, settings, examPrep: true });
		schedule = { options: plan.options, done: new Set(plan.completed.keys()) };
	} catch (err) {
		console.warn(`[sessions] calendar unavailable for ${goalId}/${nodeId}; planning without it:`, err instanceof Error ? err.message : err);
	}
	const linkable = !!schedule.options;
	const planned = planTopicLaunch(topic, mode as TopicTaskMode, { ...schedule, ...(opts.preferExam ? { preferExam: true } : {}) });
	const { task } = planned;
	const calendar = linkable && planned.calendar;
	const calendarTask: CalendarTaskRef | undefined = calendar ? {
		id: task.id, date: today, minutes: task.minutes, subject: task.topic.subject.slice(0, 300), title: task.topic.node.title.slice(0, 300),
		mode: task.mode, ...(task.kind ? { kind: task.kind } : {}), status: task.topic.status,
	} : undefined;
	return { plannedSession: { ...plannedSessionInputFor(task), ...(calendarTask ? { calendarTaskId: calendarTask.id } : {}) },
		...(calendarTask ? { calendarTask } : {}), task };
}

/**
 * planGoalSessionLaunch for a launch: never throws and never waits longer than `timeoutMs`.
 * A failure or a timeout is logged and the session starts without a plan.
 */
export async function planGoalSessionLaunchSafely(goalId: string, nodeId: string, mode: string,
	opts: { preferExam?: boolean; timeoutMs?: number; now?: Date } = {}): Promise<GoalSessionLaunchPlan | undefined> {
	const controller = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<"timeout">(resolve => {
		timer = setTimeout(() => { controller.abort(); resolve("timeout"); }, opts.timeoutMs ?? LAUNCH_PLAN_TIMEOUT_MS);
	});
	try {
		const work = planGoalSessionLaunch(goalId, nodeId, mode, { ...opts, signal: controller.signal });
		// A late failure after the timeout is not an unhandled rejection.
		work.catch(() => undefined);
		const result = await Promise.race([work, timeout]);
		if (result === "timeout") {
			console.warn(`[sessions] planning ${goalId}/${nodeId} took too long; starting without a plan`);
			return undefined;
		}
		return result;
	} catch (err) {
		console.warn(`[sessions] could not plan ${goalId}/${nodeId}; starting without a plan:`, err instanceof Error ? err.message : err);
		return undefined;
	} finally {
		clearTimeout(timer);
	}
}
