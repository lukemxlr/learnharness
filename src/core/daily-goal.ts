/**
 * D10 — pure daily learning-time projection, state validation and backup merge.
 * Time is capped once per interval union; untimed time counts fully and can be
 * corrected manually. No function here touches evidence or competencies.
 */

import { toDateKey } from "./activity/index-model.ts";
import {
	DAILY_GOAL_VERSION,
	type DailyActivityEstimate,
	type DailyGoalCorrectionEntry,
	type DailyGoalEntry,
	type DailyGoalEntryView,
	type DailyGoalExternalEntry,
	type DailyGoalState,
	type DailyGoalTimer,
	type DailyGoalTimerEntry,
	type DailyGoalTimerSegment,
	type DailyLearningTimeDay,
} from "./contracts/daily-goal.ts";

const DATE_KEY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const MS_PER_MINUTE = 60_000;

function parseOptionalText(value: unknown, maxLength: number): { ok: true; value?: string } | { ok: false } {
	if (value === undefined || value === null) return { ok: true };
	if (typeof value !== "string") return { ok: false };
	const trimmed = value.trim();
	if (trimmed.length > maxLength) return { ok: false };
	return trimmed ? { ok: true, value: trimmed } : { ok: true };
}

function isIsoTimestamp(value: unknown): value is string {
	return typeof value === "string" && Number.isFinite(Date.parse(value));
}

export function isValidDailyGoalDateKey(value: unknown): value is string {
	if (typeof value !== "string") return false;
	const match = DATE_KEY_RE.exec(value);
	if (!match) return false;
	const year = Number(match[1]);
	const month = Number(match[2]);
	const day = Number(match[3]);
	const date = new Date(year, month - 1, day);
	return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
}

export function addDailyGoalDays(dateKey: string, deltaDays: number): string {
	if (!isValidDailyGoalDateKey(dateKey)) throw new RangeError(`Invalid date key: ${dateKey}`);
	const [year, month, day] = dateKey.split("-").map(Number) as [number, number, number];
	return toDateKey(new Date(year, month - 1, day + deltaDays, 12, 0, 0, 0));
}

// shortcut: date/HH:MM keys resolve in the process-local timezone, so a remote browser in another timezone can disagree on "today"; upgrade to an explicit learner timezone when clients are not co-located with the server.
export function dailyGoalDayBoundsMs(dateKey: string): { startMs: number; endMs: number } {
	if (!isValidDailyGoalDateKey(dateKey)) throw new RangeError(`Invalid date key: ${dateKey}`);
	const [year, month, day] = dateKey.split("-").map(Number) as [number, number, number];
	return {
		startMs: new Date(year, month - 1, day, 0, 0, 0, 0).getTime(),
		endMs: new Date(year, month - 1, day + 1, 0, 0, 0, 0).getTime(),
	};
}

export function parseDailyGoalTimeMs(dateKey: string, startTime: string): number {
	if (!isValidDailyGoalDateKey(dateKey) || !TIME_RE.test(startTime)) {
		throw new RangeError(`Invalid local date/time: ${dateKey} ${startTime}`);
	}
	const [year, month, day] = dateKey.split("-").map(Number) as [number, number, number];
	const [hour, minute] = startTime.split(":").map(Number) as [number, number];
	return new Date(year, month - 1, day, hour, minute, 0, 0).getTime();
}

export function createEmptyDailyGoalState(nowIso = new Date().toISOString()): DailyGoalState {
	return {
		version: DAILY_GOAL_VERSION,
		updatedAt: nowIso,
		dailyGoalMinutes: null,
		timer: { status: "idle", segments: [] },
		entries: [],
	};
}

function parseSegment(raw: unknown): DailyGoalTimerSegment | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const obj = raw as Record<string, unknown>;
	if (!isIsoTimestamp(obj.startAt)) return null;
	if (obj.endAt === undefined) return { startAt: obj.startAt };
	if (!isIsoTimestamp(obj.endAt) || Date.parse(obj.endAt) < Date.parse(obj.startAt)) return null;
	return { startAt: obj.startAt, endAt: obj.endAt };
}

function parseTimer(raw: unknown): DailyGoalTimer | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const obj = raw as Record<string, unknown>;
	const status = obj.status;
	if (status !== "idle" && status !== "running" && status !== "paused") return null;
	if (!Array.isArray(obj.segments)) return null;
	const segments: DailyGoalTimerSegment[] = [];
	for (const item of obj.segments) {
		const segment = parseSegment(item);
		if (!segment) return null;
		segments.push(segment);
	}
	if (status === "idle" && segments.length > 0) return null;
	if (status === "running") {
		if (segments.length === 0 || segments.at(-1)?.endAt !== undefined) return null;
		if (segments.slice(0, -1).some((segment) => segment.endAt === undefined)) return null;
	}
	if (status === "paused") {
		if (segments.length === 0 || segments.some((segment) => segment.endAt === undefined)) return null;
	}
	const goalId = parseOptionalText(obj.goalId, 200);
	const subject = parseOptionalText(obj.subject, 200);
	const activity = parseOptionalText(obj.activity, 300);
	const note = parseOptionalText(obj.note, 4000);
	if (!goalId.ok || !subject.ok || !activity.ok || !note.ok) return null;
	return {
		status,
		segments,
		...(goalId.value ? { goalId: goalId.value } : {}),
		...(subject.value ? { subject: subject.value } : {}),
		...(activity.value ? { activity: activity.value } : {}),
		...(note.value ? { note: note.value } : {}),
	};
}

function parseEntryBase(obj: Record<string, unknown>): {
	id: string;
	goalId?: string;
	subject?: string;
	activity?: string;
	note?: string;
	createdAt: string;
	updatedAt: string;
} | null {
	if (typeof obj.id !== "string") return null;
	const id = obj.id.trim();
	if (!id || id.length > 200) return null;
	if (!isIsoTimestamp(obj.createdAt) || !isIsoTimestamp(obj.updatedAt)) return null;
	const goalId = parseOptionalText(obj.goalId, 200);
	const subject = parseOptionalText(obj.subject, 200);
	const activity = parseOptionalText(obj.activity, 300);
	const note = parseOptionalText(obj.note, 4000);
	if (!goalId.ok || !subject.ok || !activity.ok || !note.ok) return null;
	return {
		id,
		...(goalId.value ? { goalId: goalId.value } : {}),
		...(subject.value ? { subject: subject.value } : {}),
		...(activity.value ? { activity: activity.value } : {}),
		...(note.value ? { note: note.value } : {}),
		createdAt: obj.createdAt,
		updatedAt: obj.updatedAt,
	};
}

function parseEntry(raw: unknown): DailyGoalEntry | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const obj = raw as Record<string, unknown>;
	const base = parseEntryBase(obj);
	if (!base) return null;
	if (obj.kind === "external") {
		if (!isValidDailyGoalDateKey(obj.date)) return null;
		if (typeof obj.minutes !== "number" || !Number.isInteger(obj.minutes) || obj.minutes < 1 || obj.minutes > 1440) return null;
		if (obj.startTime !== undefined && (typeof obj.startTime !== "string" || !TIME_RE.test(obj.startTime))) return null;
		return {
			...base,
			kind: "external",
			date: obj.date,
			minutes: obj.minutes,
			...(obj.startTime !== undefined ? { startTime: obj.startTime as string } : {}),
		};
	}
	if (obj.kind === "correction") {
		if (!isValidDailyGoalDateKey(obj.date)) return null;
		if (typeof obj.minutes !== "number" || !Number.isInteger(obj.minutes) || obj.minutes === 0 || obj.minutes < -1440 || obj.minutes > 1440) return null;
		return { ...base, kind: "correction", date: obj.date, minutes: obj.minutes };
	}
	if (obj.kind === "timer") {
		if (!Array.isArray(obj.segments) || obj.segments.length === 0) return null;
		const segments: DailyGoalTimerSegment[] = [];
		for (const item of obj.segments) {
			const segment = parseSegment(item);
			if (!segment || segment.endAt === undefined) return null;
			segments.push(segment);
		}
		return { ...base, kind: "timer", segments };
	}
	return null;
}

export function parseDailyGoalState(raw: unknown): DailyGoalState | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const obj = raw as Record<string, unknown>;
	if (obj.version !== DAILY_GOAL_VERSION) return null;
	if (!isIsoTimestamp(obj.updatedAt)) return null;
	const goal = obj.dailyGoalMinutes;
	if (goal !== null && (typeof goal !== "number" || !Number.isInteger(goal) || goal < 1 || goal > 1440)) return null;
	const timer = parseTimer(obj.timer);
	if (!timer) return null;
	if (!Array.isArray(obj.entries)) return null;
	const entries: DailyGoalEntry[] = [];
	const ids = new Set<string>();
	for (const item of obj.entries) {
		const entry = parseEntry(item);
		if (!entry || ids.has(entry.id)) return null;
		ids.add(entry.id);
		entries.push(entry);
	}
	return {
		version: DAILY_GOAL_VERSION,
		updatedAt: obj.updatedAt,
		dailyGoalMinutes: goal === null ? null : (goal as number),
		timer,
		entries,
	};
}

export function mergeDailyGoalStates(local: DailyGoalState, incoming: DailyGoalState): DailyGoalState {
	const localMs = Date.parse(local.updatedAt);
	const incomingMs = Date.parse(incoming.updatedAt);
	const incomingIsNewer = incomingMs > localMs;
	const newer = incomingIsNewer ? incoming : local;
	const byId = new Map<string, DailyGoalEntry>();
	for (const entry of local.entries) byId.set(entry.id, entry);
	for (const entry of incoming.entries) {
		const existing = byId.get(entry.id);
		if (!existing || Date.parse(entry.updatedAt) > Date.parse(existing.updatedAt)) byId.set(entry.id, entry);
	}
	const entries = [...byId.values()].sort(
		(a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id.localeCompare(b.id),
	);
	return {
		version: DAILY_GOAL_VERSION,
		updatedAt: newer.updatedAt,
		dailyGoalMinutes: newer.dailyGoalMinutes,
		timer: newer.timer,
		entries,
	};
}

function normalizedGoalId(goalId?: string | null): string | null {
	const trimmed = typeof goalId === "string" ? goalId.trim() : "";
	return trimmed || null;
}

function matchesGoal(entryGoalId: string | null | undefined, filter: string | null): boolean {
	return filter === null || (entryGoalId ?? null) === filter;
}

function clipInterval(startMs: number, endMs: number, dayStart: number, dayEnd: number): { startMs: number; endMs: number } | null {
	if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return null;
	const clippedStart = Math.max(startMs, dayStart);
	const clippedEnd = Math.min(endMs, dayEnd);
	return clippedEnd > clippedStart ? { startMs: clippedStart, endMs: clippedEnd } : null;
}

function unionLengthMs(intervals: Array<{ startMs: number; endMs: number }>): number {
	if (intervals.length === 0) return 0;
	const sorted = [...intervals].sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
	let total = 0;
	let start = sorted[0]!.startMs;
	let end = sorted[0]!.endMs;
	for (let i = 1; i < sorted.length; i++) {
		const current = sorted[i]!;
		if (current.startMs > end) {
			total += end - start;
			start = current.startMs;
			end = current.endMs;
		} else if (current.endMs > end) {
			end = current.endMs;
		}
	}
	return total + (end - start);
}

function closedSegmentBounds(segment: DailyGoalTimerSegment): { startMs: number; endMs: number } | null {
	const startMs = Date.parse(segment.startAt);
	const endMs = segment.endAt === undefined ? Number.NaN : Date.parse(segment.endAt);
	if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return null;
	return { startMs, endMs };
}

export function timerElapsedMs(timer: DailyGoalTimer, nowMs: number): number {
	let total = 0;
	timer.segments.forEach((segment, index) => {
		const startMs = Date.parse(segment.startAt);
		if (!Number.isFinite(startMs)) return;
		let endMs: number;
		if (segment.endAt !== undefined) {
			endMs = Date.parse(segment.endAt);
		} else if (timer.status === "running" && index === timer.segments.length - 1) {
			endMs = nowMs;
		} else {
			return;
		}
		if (Number.isFinite(endMs) && endMs > startMs) total += endMs - startMs;
	});
	return total;
}

export function projectDailyLearningTime(input: {
	date: string;
	state: DailyGoalState;
	nowMs: number;
	goalId?: string | null;
	activity: DailyActivityEstimate;
}): DailyLearningTimeDay {
	const { date, state, nowMs, activity } = input;
	const filter = normalizedGoalId(input.goalId);
	const { startMs: dayStart, endMs: dayEnd } = dailyGoalDayBoundsMs(date);
	const timed: Array<{ startMs: number; endMs: number }> = [];
	let rawActivityTimedMs = 0;
	let rawTimerMs = 0;
	let rawExternalTimedMs = 0;
	let untimedActivityMinutes = 0;
	let untimedExternalMinutes = 0;
	let correctionMinutes = 0;

	const addTimed = (startMs: number, endMs: number): number => {
		const clipped = clipInterval(startMs, endMs, dayStart, dayEnd);
		if (!clipped) return 0;
		timed.push(clipped);
		return clipped.endMs - clipped.startMs;
	};

	for (const interval of activity.intervals) {
		if (!matchesGoal(interval.goalId, filter)) continue;
		rawActivityTimedMs += addTimed(interval.startMs, interval.endMs);
	}
	for (const item of activity.untimed) {
		if (item.date !== date || !matchesGoal(item.goalId, filter)) continue;
		if (Number.isFinite(item.minutes) && item.minutes > 0) untimedActivityMinutes += item.minutes;
	}

	const addTimerSegment = (segment: DailyGoalTimerSegment, allowOpen: boolean) => {
		const startMs = Date.parse(segment.startAt);
		if (!Number.isFinite(startMs)) return;
		const endMs = segment.endAt !== undefined ? Date.parse(segment.endAt) : allowOpen ? nowMs : Number.NaN;
		rawTimerMs += addTimed(startMs, endMs);
	};

	for (const entry of state.entries) {
		if (!matchesGoal(entry.goalId, filter)) continue;
		if (entry.kind === "timer") {
			for (const segment of entry.segments) addTimerSegment(segment, false);
			continue;
		}
		if (entry.kind === "external") {
			if (entry.startTime) {
				const startMs = parseDailyGoalTimeMs(entry.date, entry.startTime);
				rawExternalTimedMs += addTimed(startMs, startMs + entry.minutes * MS_PER_MINUTE);
			} else if (entry.date === date) {
				untimedExternalMinutes += entry.minutes;
			}
			continue;
		}
		if (entry.kind === "correction" && entry.date === date) correctionMinutes += entry.minutes;
	}

	if (matchesGoal(state.timer.goalId, filter)) {
		state.timer.segments.forEach((segment, index) => {
			const isLast = index === state.timer.segments.length - 1;
			addTimerSegment(segment, state.timer.status === "running" && isLast);
		});
	}

	const unionMs = unionLengthMs(timed);
	const timedMinutes = Math.round(unionMs / MS_PER_MINUTE);
	const untimedMinutes = Math.round(untimedActivityMinutes + untimedExternalMinutes);
	const totalMinutes = Math.max(0, timedMinutes + untimedMinutes + correctionMinutes);
	const rawTimedMs = rawActivityTimedMs + rawTimerMs + rawExternalTimedMs;
	const overlapMinutes = Math.max(0, Math.round((rawTimedMs - unionMs) / MS_PER_MINUTE));
	const goalMinutes = filter === null ? state.dailyGoalMinutes : null;
	return {
		date,
		goalId: filter,
		totalMinutes,
		goalMinutes,
		remainingMinutes: goalMinutes === null ? null : Math.max(0, goalMinutes - totalMinutes),
		progress: goalMinutes === null ? null : totalMinutes / goalMinutes,
		goalReached: goalMinutes !== null && totalMinutes >= goalMinutes,
		timedMinutes,
		untimedMinutes,
		correctionMinutes,
		overlapMinutes,
		basis: {
			estimatedMinutes: Math.round((rawActivityTimedMs + untimedActivityMinutes * MS_PER_MINUTE) / MS_PER_MINUTE),
			timerMinutes: Math.round(rawTimerMs / MS_PER_MINUTE),
			externalMinutes: Math.round((rawExternalTimedMs + untimedExternalMinutes * MS_PER_MINUTE) / MS_PER_MINUTE),
			correctionMinutes,
			overlapMinutes,
		},
	};
}

export function projectDailyLearningTimeSeries(input: {
	from: string;
	to: string;
	state: DailyGoalState;
	nowMs: number;
	goalId?: string | null;
	activity: DailyActivityEstimate;
	goalMinutesForDate?: (dateKey: string) => number | null;
}): DailyLearningTimeDay[] {
	if (!isValidDailyGoalDateKey(input.from) || !isValidDailyGoalDateKey(input.to) || input.from > input.to) {
		throw new RangeError("Invalid date range");
	}
	const days: DailyLearningTimeDay[] = [];
	let current = input.from;
	for (let guard = 0; guard < 3700; guard++) {
		const stateForDay = input.goalMinutesForDate
			? { ...input.state, dailyGoalMinutes: input.goalMinutesForDate(current) }
			: input.state;
		days.push(projectDailyLearningTime({ ...input, state: stateForDay, date: current }));
		if (current === input.to) return days;
		current = addDailyGoalDays(current, 1);
	}
	throw new RangeError("Date range too large");
}

function closedSegmentsMs(segments: readonly DailyGoalTimerSegment[]): number {
	let total = 0;
	for (const segment of segments) {
		const bounds = closedSegmentBounds(segment);
		if (bounds) total += bounds.endMs - bounds.startMs;
	}
	return total;
}

export function buildDailyGoalEntryViews(input: {
	date: string;
	state: DailyGoalState;
	nowMs: number;
	goalId?: string | null;
}): DailyGoalEntryView[] {
	const { date, state, goalId } = input;
	const filter = normalizedGoalId(goalId);
	const { startMs: dayStart, endMs: dayEnd } = dailyGoalDayBoundsMs(date);
	const views: DailyGoalEntryView[] = [];
	for (const entry of state.entries) {
		if (!matchesGoal(entry.goalId, filter)) continue;
		const common = {
			id: entry.id,
			goalId: entry.goalId,
			subject: entry.subject,
			activity: entry.activity,
			note: entry.note,
			createdAt: entry.createdAt,
			updatedAt: entry.updatedAt,
		};
		if (entry.kind === "external") {
			if (entry.startTime) {
				const startMs = parseDailyGoalTimeMs(entry.date, entry.startTime);
				const clipped = clipInterval(startMs, startMs + entry.minutes * MS_PER_MINUTE, dayStart, dayEnd);
				if (!clipped) continue;
				views.push({
					...common,
					kind: "external",
					date: entry.date,
					startTime: entry.startTime,
					minutes: entry.minutes,
					dayMinutes: Math.round((clipped.endMs - clipped.startMs) / MS_PER_MINUTE),
				});
			} else if (entry.date === date) {
				views.push({ ...common, kind: "external", date: entry.date, minutes: entry.minutes, dayMinutes: entry.minutes });
			}
			continue;
		}
		if (entry.kind === "correction") {
			if (entry.date !== date) continue;
			views.push({ ...common, kind: "correction", date: entry.date, minutes: entry.minutes, dayMinutes: entry.minutes });
			continue;
		}
		let overlapMs = 0;
		for (const segment of entry.segments) {
			const bounds = closedSegmentBounds(segment);
			if (!bounds) continue;
			const clipped = clipInterval(bounds.startMs, bounds.endMs, dayStart, dayEnd);
			if (clipped) overlapMs += clipped.endMs - clipped.startMs;
		}
		if (overlapMs <= 0) continue;
		const firstStart = Date.parse(entry.segments[0]!.startAt);
		views.push({
			...common,
			kind: "timer",
			date: toDateKey(new Date(firstStart)),
			minutes: Math.round(closedSegmentsMs(entry.segments) / MS_PER_MINUTE),
			dayMinutes: Math.round(overlapMs / MS_PER_MINUTE),
			segments: entry.segments,
		});
	}
	return views.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || a.id.localeCompare(b.id));
}
