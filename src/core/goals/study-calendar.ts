/**
 * Study calendar settings (Module 4) — pure, browser-safe.
 *
 * One record per profile, not per goal: the calendar plans every subject in
 * one shared day, so availability is global. Subject-specific choices (include
 * or leave out, priority, topics dropped or condensed) live under `subjects`,
 * keyed by goal id. Exam dates are NOT stored here: they belong to each goal
 * (`LearningGoal.examDate`) and the calendar reads them from there.
 *
 * The server persists this record in SQLite (`kv_state` key `study_calendar`);
 * the browser keeps at most a cache under `STUDY_CALENDAR_BROWSER_KEY`.
 */

import { planKey, type ScheduleOptions } from "./study-planner.ts";
import {
	type CalendarSessionLink, type PlannedSlot, STUDY_CALENDAR_MAX_REOPENED, parseAdaptiveFields, pruneHistory, pruneLinks,
} from "./adaptive-schedule.ts";

export const STUDY_CALENDAR_VERSION = 1;
/** The localStorage key earlier versions used as the only store. Now a cache. */
export const STUDY_CALENDAR_BROWSER_KEY = "learnharness.study-calendar.v1";
export const STUDY_CALENDAR_MAX_COMPLETIONS = 5000;
export const STUDY_CALENDAR_MAX_DATES = 1000;
export const STUDY_CALENDAR_MAX_SUBJECTS = 200;
export const STUDY_CALENDAR_MAX_TOPICS_PER_SUBJECT = 500;
const MAX_TASK_ID = 2000;
const MAX_LABEL = 300;
const ID_RE = /^[A-Za-z0-9_-]{1,200}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export type SubjectPriority = "high" | "normal" | "low";
export const SUBJECT_PRIORITY_VALUES: readonly SubjectPriority[] = ["high", "normal", "low"];
/** Score the scheduler adds to every session of a subject with this priority. */
export const SUBJECT_PRIORITY_BONUS: Record<SubjectPriority, number> = { high: 14, normal: 0, low: -14 };

export type StudyCompletion = { date: string; minutes: number; subject: string; title: string };
export type SubjectPlan = {
	/** False leaves the whole subject out of the calendar. Default true. */
	included: boolean;
	priority: SubjectPriority;
	/** Roadmap node ids left out of the plan. */
	droppedNodeIds: string[];
	/** Roadmap node ids whose lesson becomes a short review. */
	shortenedNodeIds: string[];
};
export type StudyCalendarSettings = {
	version: typeof STUDY_CALENDAR_VERSION;
	/** Minutes per weekday, Monday first, across all subjects. */
	weekly: number[];
	daysOff: string[];
	/** Minutes for specific dates, replacing the weekday default. */
	dateMinutes: Record<string, number>;
	/** Per-goal plan choices, by goal id. Absent goals use the defaults. */
	subjects: Record<string, SubjectPlan>;
	/** Sessions the learner checked off by hand, by calendar task id. An override of the session evidence. */
	done: Record<string, StudyCompletion>;
	/**
	 * Module 5. The real session launched for each task, judged from its evidence (written by the server
	 * only; a write from the browser never changes it). A passed or not-passed session completes its task.
	 */
	links?: Record<string, CalendarSessionLink>;
	/** Module 5. What was planned per date, so missed sessions are reported instead of rolling forward. Server-kept, bounded. */
	history?: Record<string, PlannedSlot[]>;
	/** Task ids the learner reopened although their session completed them. */
	reopened?: string[];
	updatedAt: string;
	/** When the browser-only data of an earlier version was moved to the server. */
	migratedFromBrowserAt?: string;
};

export const DEFAULT_WEEKLY_MINUTES = [90, 90, 90, 90, 90, 60, 0];

export function defaultStudyCalendar(updatedAt = new Date(0).toISOString()): StudyCalendarSettings {
	return { version: STUDY_CALENDAR_VERSION, weekly: [...DEFAULT_WEEKLY_MINUTES], daysOff: [], dateMinutes: {}, subjects: {}, done: {}, updatedAt };
}

export function defaultSubjectPlan(): SubjectPlan {
	return { included: true, priority: "normal", droppedNodeIds: [], shortenedNodeIds: [] };
}

export function subjectPlan(settings: StudyCalendarSettings, goalId: string): SubjectPlan {
	return settings.subjects[goalId] ?? defaultSubjectPlan();
}

function isRealDate(value: unknown): value is string {
	if (typeof value !== "string" || !DATE_RE.test(value)) return false;
	const d = new Date(value + "T12:00:00Z");
	return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}
const isMinutes = (value: unknown): value is number =>
	typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 1440;
const isObject = (value: unknown): value is Record<string, unknown> =>
	!!value && typeof value === "object" && !Array.isArray(value);

export type StudyCalendarParse = { ok: true; settings: StudyCalendarSettings } | { ok: false; error: string };

/**
 * Strict validation for writes: every field must have the right shape, or the
 * whole record is refused with a message naming the field. `updatedAt` is
 * optional on input; the caller stamps it.
 */
export function parseStudyCalendarSettings(raw: unknown): StudyCalendarParse {
	const fail = (error: string): StudyCalendarParse => ({ ok: false, error });
	if (!isObject(raw)) return fail("settings must be an object");
	if (raw.version !== undefined && raw.version !== STUDY_CALENDAR_VERSION) return fail(`version must be ${STUDY_CALENDAR_VERSION}`);
	const { weekly, daysOff, dateMinutes = {}, subjects = {}, done } = raw;
	if (!Array.isArray(weekly) || weekly.length !== 7 || !weekly.every(isMinutes)) {
		return fail("weekly must list 7 whole minute counts between 0 and 1440, Monday first");
	}
	if (!Array.isArray(daysOff) || daysOff.length > STUDY_CALENDAR_MAX_DATES || !daysOff.every(isRealDate)) {
		return fail(`daysOff must list at most ${STUDY_CALENDAR_MAX_DATES} dates as YYYY-MM-DD`);
	}
	if (!isObject(dateMinutes) || Object.keys(dateMinutes).length > STUDY_CALENDAR_MAX_DATES) {
		return fail(`dateMinutes must map at most ${STUDY_CALENDAR_MAX_DATES} dates to minutes`);
	}
	for (const [date, minutes] of Object.entries(dateMinutes)) {
		if (!isRealDate(date) || !isMinutes(minutes)) return fail(`dateMinutes.${date} must be a YYYY-MM-DD date with 0 to 1440 minutes`);
	}
	if (!isObject(subjects) || Object.keys(subjects).length > STUDY_CALENDAR_MAX_SUBJECTS) {
		return fail(`subjects must map at most ${STUDY_CALENDAR_MAX_SUBJECTS} goal ids to plans`);
	}
	const plans: Record<string, SubjectPlan> = {};
	for (const [goalId, plan] of Object.entries(subjects)) {
		if (!ID_RE.test(goalId) || !isObject(plan)) return fail(`subjects.${goalId} must be a plan for a valid goal id`);
		const { included = true, priority = "normal", droppedNodeIds = [], shortenedNodeIds = [] } = plan;
		if (typeof included !== "boolean") return fail(`subjects.${goalId}.included must be true or false`);
		if (!(SUBJECT_PRIORITY_VALUES as readonly unknown[]).includes(priority)) {
			return fail(`subjects.${goalId}.priority must be high, normal or low`);
		}
		for (const [field, ids] of [["droppedNodeIds", droppedNodeIds], ["shortenedNodeIds", shortenedNodeIds]] as const) {
			if (!Array.isArray(ids) || ids.length > STUDY_CALENDAR_MAX_TOPICS_PER_SUBJECT ||
				!ids.every(id => typeof id === "string" && id.length > 0 && id.length <= MAX_LABEL)) {
				return fail(`subjects.${goalId}.${field} must list at most ${STUDY_CALENDAR_MAX_TOPICS_PER_SUBJECT} topic ids`);
			}
		}
		plans[goalId] = { included, priority: priority as SubjectPriority,
			droppedNodeIds: [...new Set(droppedNodeIds as string[])].sort(),
			shortenedNodeIds: [...new Set(shortenedNodeIds as string[])].sort() };
	}
	if (!isObject(done) || Object.keys(done).length > STUDY_CALENDAR_MAX_COMPLETIONS) {
		return fail(`done must map at most ${STUDY_CALENDAR_MAX_COMPLETIONS} task ids to completions`);
	}
	const completions: Record<string, StudyCompletion> = {};
	for (const [id, entry] of Object.entries(done)) {
		if (!id || id.length > MAX_TASK_ID || !isObject(entry)) return fail("done entries must be keyed by a task id");
		const { date, minutes, subject, title } = entry;
		if (!isRealDate(date) || !isMinutes(minutes) || typeof subject !== "string" || subject.length > MAX_LABEL ||
			typeof title !== "string" || title.length > MAX_LABEL) {
			return fail("each done entry needs a date, minutes between 0 and 1440, a subject and a title");
		}
		completions[id] = { date, minutes, subject, title };
	}
	const adaptive = parseAdaptiveFields(raw);
	if (!adaptive.ok) return fail(adaptive.error);
	const stamp = (value: unknown) => typeof value === "string" && !Number.isNaN(Date.parse(value)) ? new Date(value).toISOString() : undefined;
	const updatedAt = stamp(raw.updatedAt) ?? new Date(0).toISOString();
	const migrated = stamp(raw.migratedFromBrowserAt);
	return { ok: true, settings: {
		version: STUDY_CALENDAR_VERSION, weekly: [...weekly as number[]], daysOff: [...new Set(daysOff as string[])].sort(),
		dateMinutes: Object.fromEntries(Object.entries(dateMinutes as Record<string, number>).sort(([a], [b]) => a.localeCompare(b))),
		subjects: plans, done: completions, updatedAt, ...(migrated ? { migratedFromBrowserAt: migrated } : {}),
		...withAdaptive(adaptive.links, adaptive.history, adaptive.reopened),
	} };
}

/**
 * Reads the browser-only record of earlier versions (`{ weekly, done, daysOff }`,
 * loosely validated) or a later cache of the server record. Invalid entries are
 * dropped one by one so a single bad checkmark never loses the rest.
 */
export function readBrowserStudyCalendar(raw: unknown): StudyCalendarSettings | null {
	if (!isObject(raw)) return null;
	const strict = parseStudyCalendarSettings(raw);
	if (strict.ok) return strict.settings;
	if (!Array.isArray(raw.weekly) || raw.weekly.length !== 7 || !raw.weekly.every(v => typeof v === "number" && Number.isFinite(v))) return null;
	const weekly = (raw.weekly as number[]).map(v => Math.max(0, Math.min(1440, Math.round(v))));
	const daysOff = Array.isArray(raw.daysOff) ? raw.daysOff.filter(isRealDate).slice(-STUDY_CALENDAR_MAX_DATES) : [];
	const dateMinutes: Record<string, number> = {};
	if (isObject(raw.dateMinutes)) {
		for (const [date, minutes] of Object.entries(raw.dateMinutes)) if (isRealDate(date) && isMinutes(minutes)) dateMinutes[date] = minutes;
	}
	const done: Record<string, StudyCompletion> = {};
	if (isObject(raw.done)) {
		for (const [id, entry] of Object.entries(raw.done)) {
			const one = parseStudyCalendarSettings({ weekly, daysOff: [], done: { [id]: entry } });
			if (one.ok) Object.assign(done, one.settings.done);
		}
	}
	const parsed = parseStudyCalendarSettings({ weekly, daysOff, dateMinutes, done: pruneCompletions(done),
		updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : undefined });
	return parsed.ok ? parsed.settings : null;
}

/** The adaptive fields, present only when they hold something, so older records stay byte-identical. */
function withAdaptive(links: Record<string, CalendarSessionLink> = {}, history: Record<string, PlannedSlot[]> = {}, reopened: string[] = []) {
	return {
		...(Object.keys(links).length ? { links: pruneLinks(links) } : {}),
		...(Object.keys(history).length ? { history: pruneHistory(history) } : {}),
		...(reopened.length ? { reopened: reopened.slice(-STUDY_CALENDAR_MAX_REOPENED) } : {}),
	};
}

/**
 * Server-owned fields (session links, plan history) of `stored` carried onto `next`, which came from a
 * browser. A browser copy only adds links or history dates the server does not have (offline caches).
 */
export function keepServerOwned(next: StudyCalendarSettings, stored: StudyCalendarSettings | null): StudyCalendarSettings {
	const { links: _l, history: _h, ...rest } = next;
	return { ...rest, ...withAdaptive({ ...next.links, ...stored?.links }, { ...next.history, ...stored?.history }, next.reopened) };
}

/** Keeps the newest completions when there are more than the record can hold. */
export function pruneCompletions(done: Record<string, StudyCompletion>): Record<string, StudyCompletion> {
	const entries = Object.entries(done);
	if (entries.length <= STUDY_CALENDAR_MAX_COMPLETIONS) return done;
	return Object.fromEntries(entries.sort(([, a], [, b]) => b.date.localeCompare(a.date)).slice(0, STUDY_CALENDAR_MAX_COMPLETIONS));
}

/**
 * Combines a browser copy with the server record. With no server record the
 * browser copy is taken whole (first migration). A browser copy edited later
 * than the server (offline edits) wins whole. Otherwise the server record stays
 * and only adds what the browser knows and the server lacks: checkmarks, days
 * off and per-date minutes. Nothing the learner recorded is lost.
 */
export function mergeBrowserStudyCalendar(stored: StudyCalendarSettings | null, browser: StudyCalendarSettings,
	now = new Date().toISOString()): StudyCalendarSettings {
	if (!stored) return { ...browser, updatedAt: now, migratedFromBrowserAt: now };
	if (Date.parse(browser.updatedAt) > Date.parse(stored.updatedAt)) {
		return keepServerOwned({ ...browser, done: pruneCompletions({ ...stored.done, ...browser.done }), updatedAt: now,
			migratedFromBrowserAt: stored.migratedFromBrowserAt ?? now }, stored);
	}
	const daysOff = [...new Set([...stored.daysOff, ...browser.daysOff])].sort().slice(-STUDY_CALENDAR_MAX_DATES);
	const dateMinutes = { ...browser.dateMinutes, ...stored.dateMinutes };
	const trimmed = Object.fromEntries(Object.entries(dateMinutes).sort(([a], [b]) => a.localeCompare(b)).slice(-STUDY_CALENDAR_MAX_DATES));
	return { ...stored, daysOff, dateMinutes: trimmed, done: pruneCompletions({ ...browser.done, ...stored.done }), updatedAt: now,
		migratedFromBrowserAt: stored.migratedFromBrowserAt ?? now };
}

/** Merge rule for restoring a backup into a profile that already has a calendar: newer record wins, checkmarks are unioned. */
export function mergeStudyCalendarRecords(existing: StudyCalendarSettings, incoming: StudyCalendarSettings): StudyCalendarSettings {
	const newer = Date.parse(incoming.updatedAt) > Date.parse(existing.updatedAt) ? incoming : existing;
	const older = newer === incoming ? existing : incoming;
	const links = { ...older.links };
	for (const [id, link] of Object.entries(newer.links ?? {})) {
		const other = links[id];
		if (!other || (link.checkedAt ?? link.launchedAt) >= (other.checkedAt ?? other.launchedAt)) links[id] = link;
	}
	const { links: _l, history: _h, reopened: _r, ...rest } = newer;
	return { ...rest, done: pruneCompletions({ ...older.done, ...newer.done }),
		...withAdaptive(links, { ...older.history, ...newer.history }, [...new Set([...(older.reopened ?? []), ...(newer.reopened ?? [])])]) };
}

/** The scheduler options these settings imply. */
export function scheduleOptionsFor(settings: StudyCalendarSettings): ScheduleOptions {
	const excludedGoals = new Set<string>();
	const dropped = new Set<string>();
	const shortened = new Set<string>();
	const goalBonus: Record<string, number> = {};
	for (const [goalId, plan] of Object.entries(settings.subjects)) {
		if (!plan.included) excludedGoals.add(goalId);
		if (plan.priority !== "normal") goalBonus[goalId] = SUBJECT_PRIORITY_BONUS[plan.priority];
		for (const id of plan.droppedNodeIds) dropped.add(planKey(goalId, id));
		for (const id of plan.shortenedNodeIds) shortened.add(planKey(goalId, id));
	}
	return { dateMinutes: settings.dateMinutes, goalBonus, excludedGoals, dropped, shortened };
}

/** Returns new settings with one goal's plan changed. */
export function withSubjectPlan(settings: StudyCalendarSettings, goalId: string, change: Partial<SubjectPlan>): StudyCalendarSettings {
	const next = { ...subjectPlan(settings, goalId), ...change };
	next.droppedNodeIds = [...new Set(next.droppedNodeIds)].sort();
	next.shortenedNodeIds = [...new Set(next.shortenedNodeIds)].sort();
	return { ...settings, subjects: { ...settings.subjects, [goalId]: next } };
}

/** Sets or clears (`minutes === null`) the minutes of one date. */
export function withDateMinutes(settings: StudyCalendarSettings, date: string, minutes: number | null): StudyCalendarSettings {
	const dateMinutes = { ...settings.dateMinutes };
	if (minutes === null) delete dateMinutes[date];
	else dateMinutes[date] = Math.max(0, Math.min(1440, Math.round(minutes)));
	return { ...settings, dateMinutes };
}
