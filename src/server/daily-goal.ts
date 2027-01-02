/**
 * D10 — server service for voluntary daily learning goal, activity estimate,
 * pausable timer, external entries and per-day corrections. All reads and
 * writes go through DailyGoalStore; no evidence or competency is written here.
 */

import { getPersonalProfile } from "./personal-profile.ts";
import { getStudyModesState } from "./study-modes.ts";
import { effectiveDailyGoalForDate } from "../core/learner/study-modes.ts";
import { withAppTransaction } from "../store/sqlite/db.ts";
import { readPersonalProfile, writePersonalProfile } from "../store/sqlite/personal-profile.ts";
import { PERSONAL_PROFILE_DAILY_GOAL_MIN, PERSONAL_PROFILE_DAILY_GOAL_MAX } from "../core/learner/personal-profile.ts";
import { emit } from "../core/events.ts";
import {
	addDailyGoalDays,
	buildDailyGoalEntryViews,
	computeExamSimActivityMinutes,
	createEmptyDailyGoalState,
	extractChatActivityBursts,
	extractFlashcardActivityGroups,
	isValidDailyGoalDateKey,
	parseDailyGoalTimeMs,
	dailyGoalDayBoundsMs,
	projectDailyLearningTime,
	projectDailyLearningTimeSeries,
	randomUuid,
	timerElapsedMs,
	toDateKey,
	type DailyActivityEstimate,
	type DailyGoalActivityInterval,
	type DailyGoalCorrectionEntry,
	type DailyGoalEntry,
	type DailyGoalEntryView,
	type DailyGoalExternalEntry,
	type DailyGoalOption,
	type DailyGoalSnapshot,
	type DailyGoalState,
	type DailyGoalTimer,
	type DailyGoalTimerEntry,
	type DailyGoalTimerView,
	type DailyGoalUntimedActivity,
	type DailyLearningTimeDay,
} from "../core/index.ts";
import { getOrBuildActivityIndex } from "./activity-index.ts";
import { stores } from "./stores.ts";

const EMPTY_STATE_UPDATED_AT = "1970-01-01T00:00:00.000Z";
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const MS_PER_MINUTE = 60_000;

export class DailyGoalError extends Error {
	readonly status: 400 | 404 | 409;

	constructor(message: string, status: 400 | 404 | 409 = 400) {
		super(message);
		this.name = "DailyGoalError";
		this.status = status;
	}
}

export interface DailyGoalTimerInput {
	goalId?: string | null;
	subject?: string;
	activity?: string;
	note?: string;
}

export interface DailyGoalExternalInput {
	minutes: number;
	date?: string;
	startTime?: string | null;
	goalId?: string | null;
	subject?: string;
	activity?: string;
	note?: string;
}

export interface DailyGoalCorrectionInput {
	minutes: number;
	date?: string;
	goalId?: string | null;
	note?: string;
}

export interface DailyGoalEntryPatch {
	date?: string | null;
	minutes?: number | null;
	startTime?: string | null;
	goalId?: string | null;
	subject?: string | null;
	activity?: string | null;
	note?: string | null;
}

function loadState(): DailyGoalState {
	return stores.dailyGoalStore.readState() ?? createEmptyDailyGoalState(EMPTY_STATE_UPDATED_AT);
}

// Keep the target in the voluntary profile only; an active study mode overlays it temporarily without mutating normal settings.
export function projectionState(dateKey = toDateKey(new Date())): DailyGoalState {
	const normalTarget = getPersonalProfile().preferences.dailyGoalMinutes ?? null;
	const effectiveTarget = effectiveDailyGoalForDate(getStudyModesState(), normalTarget, dateKey);
	return { ...loadState(), dailyGoalMinutes: effectiveTarget };
}

export function dailyGoalTargetForDateResolver(): (dateKey: string) => number | null {
	const normalTarget = getPersonalProfile().preferences.dailyGoalMinutes ?? null;
	const modes = getStudyModesState();
	return (dateKey: string) => effectiveDailyGoalForDate(modes, normalTarget, dateKey);
}

function ensureNow(now?: Date): Date {
	const date = now ?? new Date();
	if (!Number.isFinite(date.getTime())) throw new DailyGoalError("Invalid current time.");
	return date;
}

function nextTimestamp(previous: string, now: Date): string {
	const nowMs = now.getTime();
	const previousMs = Date.parse(previous);
	return new Date(Math.max(nowMs, Number.isFinite(previousMs) ? previousMs + 1 : nowMs)).toISOString();
}

function hasPatchField(patch: DailyGoalEntryPatch, key: keyof DailyGoalEntryPatch): boolean {
	return Object.prototype.hasOwnProperty.call(patch, key);
}

function validateTargetMinutes(value: unknown): number | null {
	if (value === null) return null;
	if (typeof value !== "number" || !Number.isInteger(value) || value < PERSONAL_PROFILE_DAILY_GOAL_MIN || value > PERSONAL_PROFILE_DAILY_GOAL_MAX) {
		throw new DailyGoalError(`Daily goal must be a whole number of minutes between ${PERSONAL_PROFILE_DAILY_GOAL_MIN} and ${PERSONAL_PROFILE_DAILY_GOAL_MAX}, or null to turn it off.`);
	}
	return value;
}

function validateDate(value: unknown, field = "date"): string {
	if (!isValidDailyGoalDateKey(value)) throw new DailyGoalError(`${field} must be a valid YYYY-MM-DD date.`);
	return value;
}

function validateExternalMinutes(value: unknown): number {
	if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 1440) {
		throw new DailyGoalError("Duration must be a whole number of minutes between 1 and 1440.");
	}
	return value;
}

function validateCorrectionMinutes(value: unknown): number {
	if (typeof value !== "number" || !Number.isInteger(value) || value === 0 || value < -1440 || value > 1440) {
		throw new DailyGoalError("Correction must be a non-zero whole number of minutes between -1440 and 1440.");
	}
	return value;
}

function validateStartTime(value: unknown): string | undefined {
	if (value === undefined || value === null || value === "") return undefined;
	if (typeof value !== "string" || !TIME_RE.test(value)) {
		throw new DailyGoalError("Time must use HH:MM (24-hour) format.");
	}
	return value;
}

function validateOptionalText(value: unknown, field: string, maxLength: number): string | undefined {
	if (value === undefined || value === null) return undefined;
	if (typeof value !== "string") throw new DailyGoalError(`${field} must be text.`);
	const trimmed = value.trim();
	if (trimmed.length > maxLength) throw new DailyGoalError(`${field} is too long.`);
	return trimmed || undefined;
}

function resolveGoalId(value: unknown): string | undefined {
	if (value === undefined || value === null || value === "") return undefined;
	if (typeof value !== "string") throw new DailyGoalError("Learning goal must be a goal id.");
	const goalId = value.trim();
	if (!goalId) return undefined;
	const goal = stores.goalsStore.getGoal(goalId);
	if (!goal || goal.status === "archived") throw new DailyGoalError("Learning goal not found.");
	return goal.id;
}

function normalizeReadDate(value: unknown, fallback: string): string {
	if (value === undefined || value === null) return fallback;
	if (!isValidDailyGoalDateKey(value)) throw new DailyGoalError("date must be a valid YYYY-MM-DD date.");
	return value;
}

function normalizeReadGoalId(value: unknown): string | null {
	if (value === undefined || value === null || value === "") return null;
	if (typeof value !== "string") throw new DailyGoalError("goalId must be a goal id.");
	return value.trim() || null;
}

function commit(state: DailyGoalState): DailyGoalState {
	stores.dailyGoalStore.writeState(state);
	emit("daily-goal-changed", {});
	return state;
}

export function collectActivityEstimate(include: (kind: import("../core/contracts/activity.ts").ActivityKind, subject: string, id?: string, goalId?: string | null) => boolean = () => true): DailyActivityEstimate {
	const intervals: DailyGoalActivityInterval[] = [];
	const untimed: DailyGoalUntimedActivity[] = [];
	for (const summary of stores.chatStore.listChats()) {
		const chat = stores.chatStore.getChat(summary.id);
		if (!chat) continue;
		const goalId = chat.learningContext?.goalId ?? null;
		if (!include(chat.kind === "practice" ? "practice" : "lesson", chat.learningContext?.subject?.trim() || "General", chat.id, goalId)) continue;
		for (const burst of extractChatActivityBursts(chat)) {
			intervals.push({
				startMs: burst.startMs,
				endMs: burst.startMs + burst.minutes * MS_PER_MINUTE,
				goalId,
			});
		}
	}
	for (const sim of stores.examSimStore.listFullSimulations()) {
		if (!include("exam", sim.subject || "Exam Practice", sim.id, sim.goalId)) continue;
		const minutes = computeExamSimActivityMinutes(sim);
		if (minutes <= 0) continue;
		const submitted = sim.submittedAt ?? sim.updatedAt;
		const dateKey = toDateKey(submitted);
		if (!isValidDailyGoalDateKey(dateKey)) continue;
		const anchor = new Date(submitted);
		const hour = Number.isFinite(anchor.getTime()) ? anchor.getHours() : 0;
		const startMs = parseDailyGoalTimeMs(dateKey, `${String(hour).padStart(2, "0")}:00`);
		intervals.push({
			startMs,
			endMs: startMs + minutes * MS_PER_MINUTE,
			goalId: sim.goalId ?? null,
		});
	}
	const index = getOrBuildActivityIndex();
	if (index.flashcardsWatermark?.byDay) {
		for (const [dateKey, count] of Object.entries(index.flashcardsWatermark.byDay)) {
			if (count <= 0 || !isValidDailyGoalDateKey(dateKey)) continue;
			const groups = extractFlashcardActivityGroups(index, dateKey, count);
			let cursorMs = Number.NEGATIVE_INFINITY;
			const timedGroups = groups
				.filter((group) => group.minutes > 0 && group.hour >= 0 && group.hour < 24)
				.sort((a, b) => a.hour - b.hour);
			for (const group of groups) {
				if (group.minutes > 0 && (group.hour < 0 || group.hour >= 24) && include("cards", group.subject)) {
					untimed.push({ date: dateKey, minutes: group.minutes });
				}
			}
			for (const group of timedGroups) {
				const hourStartMs = parseDailyGoalTimeMs(dateKey, `${String(group.hour).padStart(2, "0")}:00`);
				// Same-hour groups are packed back-to-back so they stay additive while a timer still overlaps once.
				const startMs = Math.max(hourStartMs, cursorMs);
				const endMs = startMs + group.minutes * MS_PER_MINUTE;
				if (include("cards", group.subject)) intervals.push({ startMs, endMs });
				cursorMs = endMs;
			}
		}
	}
	return { intervals, untimed };
}

function listGoalOptions(state: DailyGoalState): DailyGoalOption[] {
	const referenced = new Set<string>();
	for (const entry of state.entries) if (entry.goalId) referenced.add(entry.goalId);
	if (state.timer.goalId) referenced.add(state.timer.goalId);
	return stores.goalsStore
		.listGoals()
		.filter((goal) => goal.status === "active" || referenced.has(goal.id))
		.map((goal) => ({
			id: goal.id,
			title: goal.title,
			subject: goal.subject,
			kind: goal.kind,
			...(goal.status === "archived" ? { archived: true } : {}),
		}));
}

function buildTimerView(timer: DailyGoalTimer, nowMs: number): DailyGoalTimerView {
	return {
		status: timer.status,
		elapsedMs: timerElapsedMs(timer, nowMs),
		...(timer.segments[0] ? { startedAt: timer.segments[0].startAt } : {}),
		...(timer.goalId ? { goalId: timer.goalId } : {}),
		...(timer.subject ? { subject: timer.subject } : {}),
		...(timer.activity ? { activity: timer.activity } : {}),
		...(timer.note ? { note: timer.note } : {}),
	};
}

export function setDailyGoalMinutes(targetMinutes: number | null, now?: Date): DailyGoalState {
	ensureNow(now);
	const target = validateTargetMinutes(targetMinutes);
	withAppTransaction(db => {
		const profile = readPersonalProfile(db);
		if ((profile.preferences.dailyGoalMinutes ?? null) === target) return;
		if (target === null) delete profile.preferences.dailyGoalMinutes;
		else profile.preferences.dailyGoalMinutes = target;
		writePersonalProfile(db, profile);
	});
	return projectionState();
}

export function startDailyGoalTimer(input: DailyGoalTimerInput = {}, now?: Date): DailyGoalState {
	const nowDate = ensureNow(now);
	const state = loadState();
	if (state.timer.status !== "idle") throw new DailyGoalError("A timer is already running or paused.", 409);
	const goalId = resolveGoalId(input.goalId);
	const subject = validateOptionalText(input.subject, "subject", 200);
	const activity = validateOptionalText(input.activity, "activity", 300);
	const note = validateOptionalText(input.note, "note", 4000);
	const updatedAt = nextTimestamp(state.updatedAt, nowDate);
	const timer: DailyGoalTimer = {
		status: "running",
		segments: [{ startAt: nowDate.toISOString() }],
		...(goalId ? { goalId } : {}),
		...(subject ? { subject } : {}),
		...(activity ? { activity } : {}),
		...(note ? { note } : {}),
	};
	return commit({ ...state, updatedAt, timer });
}

export function pauseDailyGoalTimer(now?: Date): DailyGoalState {
	const nowDate = ensureNow(now);
	const state = loadState();
	if (state.timer.status !== "running") throw new DailyGoalError("No running timer to pause.", 409);
	const updatedAt = nextTimestamp(state.updatedAt, nowDate);
	const segments = state.timer.segments.map((segment) => ({ ...segment }));
	const last = segments.at(-1)!;
	const startMs = Date.parse(last.startAt);
	last.endAt = new Date(Math.max(nowDate.getTime(), Number.isFinite(startMs) ? startMs : nowDate.getTime())).toISOString();
	return commit({ ...state, updatedAt, timer: { ...state.timer, status: "paused", segments } });
}

export function resumeDailyGoalTimer(now?: Date): DailyGoalState {
	const nowDate = ensureNow(now);
	const state = loadState();
	if (state.timer.status !== "paused") throw new DailyGoalError("No paused timer to resume.", 409);
	const updatedAt = nextTimestamp(state.updatedAt, nowDate);
	const timer: DailyGoalTimer = {
		...state.timer,
		status: "running",
		segments: [...state.timer.segments, { startAt: nowDate.toISOString() }],
	};
	return commit({ ...state, updatedAt, timer });
}

export function stopDailyGoalTimer(now?: Date): DailyGoalState {
	const nowDate = ensureNow(now);
	const state = loadState();
	if (state.timer.status === "idle") throw new DailyGoalError("No active timer to stop.", 409);
	const updatedAt = nextTimestamp(state.updatedAt, nowDate);
	const closedSegments = state.timer.segments.map((segment, index) => {
		if (segment.endAt !== undefined) return { ...segment };
		if (state.timer.status !== "running" || index !== state.timer.segments.length - 1) return { ...segment };
		const startMs = Date.parse(segment.startAt);
		return {
			...segment,
			endAt: new Date(Math.max(nowDate.getTime(), Number.isFinite(startMs) ? startMs : nowDate.getTime())).toISOString(),
		};
	});
	const segments = closedSegments.filter((segment) => {
		if (segment.endAt === undefined) return false;
		return Date.parse(segment.endAt) > Date.parse(segment.startAt);
	});
	let entries = state.entries;
	if (segments.length > 0) {
		const timer = state.timer;
		const entry: DailyGoalTimerEntry = {
			id: randomUuid(),
			kind: "timer",
			segments: segments.map((segment) => ({ startAt: segment.startAt, endAt: segment.endAt! })),
			createdAt: segments[0]!.startAt,
			updatedAt,
			...(timer.goalId ? { goalId: timer.goalId } : {}),
			...(timer.subject ? { subject: timer.subject } : {}),
			...(timer.activity ? { activity: timer.activity } : {}),
			...(timer.note ? { note: timer.note } : {}),
		};
		entries = [...entries, entry];
	}
	return commit({
		...state,
		updatedAt,
		timer: { status: "idle", segments: [] },
		entries,
	});
}

export function addDailyGoalExternalEntry(input: DailyGoalExternalInput, now?: Date): DailyGoalState {
	const nowDate = ensureNow(now);
	const state = loadState();
	const updatedAt = nextTimestamp(state.updatedAt, nowDate);
	const minutes = validateExternalMinutes(input.minutes);
	const date = input.date === undefined || input.date === null ? toDateKey(nowDate) : validateDate(input.date);
	const startTime = validateStartTime(input.startTime);
	const goalId = resolveGoalId(input.goalId);
	const subject = validateOptionalText(input.subject, "subject", 200);
	const activity = validateOptionalText(input.activity, "activity", 300);
	const note = validateOptionalText(input.note, "note", 4000);
	const entry: DailyGoalExternalEntry = {
		id: randomUuid(),
		kind: "external",
		date,
		minutes,
		...(startTime ? { startTime } : {}),
		...(goalId ? { goalId } : {}),
		...(subject ? { subject } : {}),
		...(activity ? { activity } : {}),
		...(note ? { note } : {}),
		createdAt: updatedAt,
		updatedAt,
	};
	return commit({ ...state, updatedAt, entries: [...state.entries, entry] });
}

export function addDailyGoalCorrection(input: DailyGoalCorrectionInput, now?: Date): DailyGoalState {
	const nowDate = ensureNow(now);
	const state = loadState();
	const updatedAt = nextTimestamp(state.updatedAt, nowDate);
	const minutes = validateCorrectionMinutes(input.minutes);
	const date = input.date === undefined || input.date === null ? toDateKey(nowDate) : validateDate(input.date);
	const goalId = resolveGoalId(input.goalId);
	const note = validateOptionalText(input.note, "note", 4000);
	const entry: DailyGoalCorrectionEntry = {
		id: randomUuid(),
		kind: "correction",
		date,
		minutes,
		...(goalId ? { goalId } : {}),
		...(note ? { note } : {}),
		createdAt: updatedAt,
		updatedAt,
	};
	return commit({ ...state, updatedAt, entries: [...state.entries, entry] });
}

export function updateDailyGoalEntry(id: string, patch: DailyGoalEntryPatch, now?: Date): DailyGoalState {
	const nowDate = ensureNow(now);
	if (typeof id !== "string" || !id.trim()) throw new DailyGoalError("Entry id is required.");
	const state = loadState();
	const index = state.entries.findIndex((entry) => entry.id === id);
	if (index < 0) throw new DailyGoalError("Entry not found.", 404);
	const existing = state.entries[index]!;
	if (existing.kind === "timer") throw new DailyGoalError("Timer sessions cannot be edited; delete the entry and add time instead.");
	const updatedAt = nextTimestamp(state.updatedAt, nowDate);
	const candidate: Record<string, unknown> = { ...existing };
	if (hasPatchField(patch, "date")) candidate.date = validateDate(patch.date);
	if (hasPatchField(patch, "minutes")) {
		candidate.minutes = existing.kind === "external"
			? validateExternalMinutes(patch.minutes)
			: validateCorrectionMinutes(patch.minutes);
	}
	if (existing.kind === "external" && hasPatchField(patch, "startTime")) {
		const startTime = validateStartTime(patch.startTime);
		if (startTime) candidate.startTime = startTime;
		else delete candidate.startTime;
	}
	if (hasPatchField(patch, "goalId")) {
		const raw = patch.goalId;
		if (raw === undefined || raw === null || raw === "") {
			delete candidate.goalId;
		} else if (typeof raw !== "string") {
			throw new DailyGoalError("Learning goal must be a goal id.");
		} else {
			const goalId = raw.trim();
			if (!goalId) delete candidate.goalId;
			else if (goalId === existing.goalId) candidate.goalId = goalId;
			else candidate.goalId = resolveGoalId(goalId);
		}
	}
	if (hasPatchField(patch, "note")) {
		const note = validateOptionalText(patch.note, "note", 4000);
		if (note) candidate.note = note;
		else delete candidate.note;
	}
	if (existing.kind === "external" && hasPatchField(patch, "subject")) {
		const subject = validateOptionalText(patch.subject, "subject", 200);
		if (subject) candidate.subject = subject;
		else delete candidate.subject;
	}
	if (existing.kind === "external" && hasPatchField(patch, "activity")) {
		const activity = validateOptionalText(patch.activity, "activity", 300);
		if (activity) candidate.activity = activity;
		else delete candidate.activity;
	}
	candidate.createdAt = existing.createdAt;
	candidate.updatedAt = updatedAt;
	const nextEntry = candidate as unknown as DailyGoalEntry;
	const entries = state.entries.map((entry, entryIndex) => (entryIndex === index ? nextEntry : entry));
	return commit({ ...state, updatedAt, entries });
}

export function deleteDailyGoalEntry(id: string, now?: Date): DailyGoalState {
	const nowDate = ensureNow(now);
	if (typeof id !== "string" || !id.trim()) throw new DailyGoalError("Entry id is required.");
	const state = loadState();
	const index = state.entries.findIndex((entry) => entry.id === id);
	if (index < 0) throw new DailyGoalError("Entry not found.", 404);
	const updatedAt = nextTimestamp(state.updatedAt, nowDate);
	return commit({
		...state,
		updatedAt,
		entries: state.entries.filter((entry) => entry.id !== id),
	});
}

export function getDailyLearningTime(options: {
	date: string;
	goalId?: string | null;
	now?: Date;
}): DailyLearningTimeDay {
	const nowDate = ensureNow(options.now);
	const date = validateDate(options.date);
	const goalId = normalizeReadGoalId(options.goalId);
	const state = projectionState(date);
	const activity = collectActivityEstimate();
	return projectDailyLearningTime({ date, state, nowMs: nowDate.getTime(), goalId, activity });
}

export function getDailyLearningTimeSeries(options: {
	from: string;
	to: string;
	goalId?: string | null;
	now?: Date;
}): DailyLearningTimeDay[] {
	const nowDate = ensureNow(options.now);
	const from = validateDate(options.from, "from");
	const to = validateDate(options.to, "to");
	if (from > to) throw new DailyGoalError("from must not be after to.");
	if (to > addDailyGoalDays(from, 365)) throw new DailyGoalError("Date range must not exceed 366 days.");
	const goalId = normalizeReadGoalId(options.goalId);
	const state = projectionState(to);
	const activity = collectActivityEstimate();
	const goalMinutesForDate = dailyGoalTargetForDateResolver();
	return projectDailyLearningTimeSeries({ from, to, state, nowMs: nowDate.getTime(), goalId, activity, goalMinutesForDate });
}

export function getDailyGoalSnapshot(options: {
	date?: string;
	goalId?: string | null;
	now?: Date;
} = {}): DailyGoalSnapshot {
	const nowDate = ensureNow(options.now);
	const today = toDateKey(nowDate);
	const date = normalizeReadDate(options.date, today);
	const goalId = normalizeReadGoalId(options.goalId);
	const state = projectionState(date);
	const activity = collectActivityEstimate();
	const day = projectDailyLearningTime({ date, state, nowMs: nowDate.getTime(), goalId, activity });
	const entries: DailyGoalEntryView[] = buildDailyGoalEntryViews({ date, state, nowMs: nowDate.getTime(), goalId });
	return {
		date,
		today,
		goalId: day.goalId,
		dailyGoalMinutes: day.goalMinutes,
		totalMinutes: day.totalMinutes,
		remainingMinutes: day.remainingMinutes,
		progress: day.progress,
		goalReached: day.goalReached,
		timedMinutes: day.timedMinutes,
		untimedMinutes: day.untimedMinutes,
		correctionMinutes: day.correctionMinutes,
		overlapMinutes: day.overlapMinutes,
		basis: day.basis,
		msUntilMidnight: dailyGoalDayBoundsMs(today).endMs - nowDate.getTime(),
		timer: buildTimerView(state.timer, nowDate.getTime()),
		entries,
		goals: listGoalOptions(state),
	};
}
