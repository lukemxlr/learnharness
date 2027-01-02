import { randomUUID } from "node:crypto";
import { toDateKey } from "../core/activity/index-model.ts";
import { addDailyGoalDays, isValidDailyGoalDateKey } from "../core/daily-goal.ts";
import type { GoalWithReadiness } from "../core/contracts/goals.ts";
import type { CompetencyDerivedState, CompetencyRecord } from "../core/contracts/learner.ts";
import type { ReviewPool } from "../core/learner/mixed-review.ts";
import {
	BUILTIN_STUDY_MODE_IDS,
	computeExamSprintProposal,
	computePostPauseReentry,
	computeUpcomingPausePrep,
	createBuiltinStudyModes,
	parseStudyMode,
	parseStudyModeSchedule,
	REENTRY_WINDOW_DAYS,
	resolveActiveStudyMode,
	STUDY_MODE_SCHEDULES_MAX_COUNT,
	STUDY_MODES_MAX_COUNT,
	type ActiveStudyModeView,
	type StudyModeSchedule,
	type StudyModesOverview,
	type StudyModesState,
} from "../core/learner/study-modes.ts";
import { emitAppDbEvent, withAppReadTransaction, withAppTransaction } from "../store/sqlite/db.ts";
import { readPersonalProfile } from "../store/sqlite/personal-profile.ts";
import { readStudyModes, writeStudyModes } from "../store/sqlite/study-modes.ts";
import { listGoalsWithReadiness } from "./goals.ts";
import { getLearnerMemorySnapshot } from "./learner-memory.ts";
import { stores } from "./stores.ts";

export class StudyModeError extends Error {
	constructor(
		message: string,
		readonly status: 400 | 404 = 400,
	) {
		super(message);
		this.name = "StudyModeError";
	}
}

const BUILTIN_ID_SET = new Set<string>(BUILTIN_STUDY_MODE_IDS);

function scheduleEffectiveRange(s: StudyModeSchedule): { start: string; end: string } | null {
	if (s.status === "cancelled") return null;
	const start = s.startDate ?? "0000-01-01";
	if (s.endedEarlyAt) {
		const dayBeforeEnd = addDailyGoalDays(s.endedEarlyAt, -1);
		const end = s.endDate && s.endDate < dayBeforeEnd ? s.endDate : dayBeforeEnd;
		if (end < start) return null; // zero effective days
		return { start, end };
	}
	return { start, end: s.endDate ?? "9999-12-31" };
}

function rangesOverlap(a: { start: string; end: string }, b: { start: string; end: string }): boolean {
	return a.start <= b.end && b.start <= a.end;
}

function pruneHistoricalSchedules(schedules: readonly StudyModeSchedule[], today: string): StudyModeSchedule[] {
	// 1. Always drop cancelled or zero-effective-day schedules (they match zero dates historically or actively).
	let kept = schedules.filter((s) => scheduleEffectiveRange(s) !== null);
	if (kept.length < STUDY_MODE_SCHEDULES_MAX_COUNT) return kept;

	// 2. Only when at capacity: prune oldest completed historical overlap clusters strictly outside the
	//    active/re-entry window atomically so an overridden pause is never uncovered.
	const protectedCutoff = addDailyGoalDays(today, -REENTRY_WINDOW_DAYS);
	while (kept.length >= STUDY_MODE_SCHEDULES_MAX_COUNT) {
		const ranges = kept.map((s) => scheduleEffectiveRange(s)!);
		const visited = new Set<number>();
		let oldestPrunableCluster: { indices: number[]; latestEnd: string } | null = null;

		for (let i = 0; i < kept.length; i++) {
			if (visited.has(i)) continue;
			const component: number[] = [];
			const queue = [i];
			visited.add(i);
			while (queue.length > 0) {
				const cur = queue.shift()!;
				component.push(cur);
				for (let j = 0; j < kept.length; j++) {
					if (visited.has(j)) continue;
					if (rangesOverlap(ranges[cur]!, ranges[j]!)) {
						visited.add(j);
						queue.push(j);
					}
				}
			}

			let prunable = true;
			let latestEnd = "";
			for (const idx of component) {
				const s = kept[idx]!;
				const r = ranges[idx]!;
				const isHistorical = s.status === "ended" || Boolean(s.endDate && s.endDate < today);
				if (!isHistorical || r.end >= protectedCutoff) {
					prunable = false;
					break;
				}
				if (r.end > latestEnd) latestEnd = r.end;
			}
			if (!prunable) continue;
			if (!oldestPrunableCluster || latestEnd < oldestPrunableCluster.latestEnd) {
				oldestPrunableCluster = { indices: component, latestEnd };
			}
		}

		if (!oldestPrunableCluster) break;
		const dropSet = new Set(oldestPrunableCluster.indices);
		kept = kept.filter((_, idx) => !dropSet.has(idx));
	}
	return kept;
}

function optionalDateField(value: unknown, fieldName: string): string | undefined {
	if (value === undefined || value === null || value === "") return undefined;
	if (typeof value !== "string" || !isValidDailyGoalDateKey(value.trim())) {
		throw new StudyModeError(`Invalid ${fieldName}.`);
	}
	return value.trim();
}

function optionalStringField(value: unknown, fieldName: string): string | undefined {
	if (value === undefined || value === null || value === "") return undefined;
	if (typeof value !== "string" || !value.trim()) {
		throw new StudyModeError(`Invalid ${fieldName}.`);
	}
	return value.trim();
}

export function getStudyModesState(): StudyModesState {
	return withAppReadTransaction((db) => readStudyModes(db));
}

export function getActiveStudyMode(now = new Date()): ActiveStudyModeView | null {
	const today = toDateKey(now);
	return resolveActiveStudyMode(getStudyModesState(), today);
}

export function getStudyModesOverview(
	now = new Date(),
	context?: {
		goals?: readonly GoalWithReadiness[];
		competencies?: ReadonlyArray<CompetencyRecord & { state: CompetencyDerivedState }>;
		recentSessions?: ReadonlyArray<{ id: string; title: string; pendingProblem?: boolean; pendingQuestion?: boolean }>;
		reviewPool?: ReviewPool;
	},
): StudyModesOverview {
	const today = toDateKey(now);
	const { state, normalDailyGoal } = withAppReadTransaction((db) => ({
		state: readStudyModes(db),
		normalDailyGoal: readPersonalProfile(db).preferences.dailyGoalMinutes ?? 25,
	}));
	const active = resolveActiveStudyMode(state, today);
	const goals = context?.goals ?? listGoalsWithReadiness(now);
	const competencies = context?.competencies ?? getLearnerMemorySnapshot(now).competencies;
	const recentSessions = context?.recentSessions ?? stores.chatStore.listChats().slice(0, 6);
	const reviewPool: ReviewPool = context?.reviewPool ?? { topics: [], cards: [], cardGoals: [], checksByCard: {} };

	return {
		today,
		state,
		active,
		upcomingPausePrep: computeUpcomingPausePrep(state, today, goals, competencies, recentSessions),
		examSprintProposal: computeExamSprintProposal(state, today, goals),
		reentry: computePostPauseReentry(state, today, reviewPool, goals, normalDailyGoal),
	};
}

export function mutateStudyModes(raw: unknown, now = new Date()): StudyModesOverview {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		throw new StudyModeError("Invalid study mode request.");
	}
	const data = raw as Record<string, unknown>;
	const action = data.action;
	const today = toDateKey(now);
	const nowIso = now.toISOString();

	withAppTransaction((db) => {
		const state = readStudyModes(db);
		const modeIds = new Set(state.modes.map((m) => m.id));

		if (action === "save_mode") {
			const rawMode = data.mode;
			if (!rawMode || typeof rawMode !== "object" || Array.isArray(rawMode)) {
				throw new StudyModeError("Mode payload is required.");
			}
			const candidate = rawMode as Record<string, unknown>;
			const id =
				typeof candidate.id === "string" && candidate.id.trim()
					? candidate.id.trim()
					: `mode_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
			const builtinTemplate = createBuiltinStudyModes().find((m) => m.id === id);
			const parsed = parseStudyMode({
				...candidate,
				id,
				...(builtinTemplate
					? {
							builtin: true,
							...(candidate.templateKind === undefined ? { templateKind: builtinTemplate.templateKind } : {}),
						}
					: {}),
			});
			if (!parsed.ok) throw new StudyModeError(parsed.error);
			const exists = state.modes.some((m) => m.id === parsed.mode.id);
			if (!exists && state.modes.length >= STUDY_MODES_MAX_COUNT) {
				throw new StudyModeError(`At most ${STUDY_MODES_MAX_COUNT} study modes are supported.`);
			}
			const nextModes = exists
				? state.modes.map((m) => (m.id === parsed.mode.id ? parsed.mode : m))
				: [...state.modes, parsed.mode];
			writeStudyModes(db, { ...state, modes: nextModes });
		} else if (action === "delete_mode") {
			const modeId = typeof data.modeId === "string" ? data.modeId.trim() : "";
			if (!modeId) throw new StudyModeError("modeId is required.");
			if (BUILTIN_ID_SET.has(modeId)) {
				throw new StudyModeError("Built-in templates cannot be deleted.");
			}
			if (!modeIds.has(modeId)) throw new StudyModeError("Study mode not found.", 404);
			writeStudyModes(db, {
				...state,
				modes: state.modes.filter((m) => m.id !== modeId),
				schedules: state.schedules.filter((s) => s.modeId !== modeId),
			});
		} else if (action === "reset_template") {
			const modeId = typeof data.modeId === "string" ? data.modeId.trim() : "";
			const builtin = createBuiltinStudyModes().find((m) => m.id === modeId);
			if (!builtin) throw new StudyModeError("Unknown built-in template.");
			writeStudyModes(db, {
				...state,
				modes: state.modes.map((m) => (m.id === modeId ? builtin : m)),
			});
		} else if (action === "activate_now") {
			const modeId = typeof data.modeId === "string" ? data.modeId.trim() : "";
			if (!modeId || !modeIds.has(modeId)) throw new StudyModeError("Study mode not found.", 404);
			if (modeId === "normal") {
				if (
					data.endDate !== undefined ||
					data.linkedGoalId !== undefined ||
					data.dailyGoalMinutesOverride !== undefined ||
					data.prioritySubjectsOverride !== undefined
				) {
					throw new StudyModeError("Activating Normal mode does not accept schedule overrides.");
				}
				// Switching to Normal ends any currently active manual/range/weekly override cleanly for today
				const nextSchedules = state.schedules.map((s) => {
					if (s.status !== "active") return s;
					if (s.kind === "weekly") {
						return s.excludedDates.includes(today) ? s : { ...s, excludedDates: [...s.excludedDates, today].sort(), updatedAt: nowIso };
					}
					if ((!s.startDate || s.startDate <= today) && (!s.endDate || s.endDate >= today)) {
						return { ...s, status: "ended" as const, endedEarlyAt: today, updatedAt: nowIso };
					}
					return s;
				});
				writeStudyModes(db, { ...state, schedules: nextSchedules });
			} else {
				const endDate = optionalDateField(data.endDate, "endDate");
				const linkedGoalId = optionalStringField(data.linkedGoalId, "linkedGoalId");
				const parsed = parseStudyModeSchedule(
					{
						id: `sch_${randomUUID().replace(/-/g, "").slice(0, 12)}`,
						modeId,
						kind: "manual",
						startDate: today,
						...(endDate ? { endDate } : {}),
						excludedDates: [],
						status: "active",
						...(linkedGoalId ? { linkedGoalId } : {}),
						...(data.dailyGoalMinutesOverride !== undefined
							? { dailyGoalMinutesOverride: data.dailyGoalMinutesOverride }
							: {}),
						...(data.prioritySubjectsOverride !== undefined
							? { prioritySubjectsOverride: data.prioritySubjectsOverride }
							: {}),
						createdAt: nowIso,
						updatedAt: nowIso,
					},
					modeIds,
				);
				if (!parsed.ok) throw new StudyModeError(parsed.error);
				// End any prior active manual override (only mark endedEarlyAt if it was still active today, never overwrite an expired endDate).
				const closed = state.schedules.map((s) => {
					if (s.kind !== "manual" || s.status !== "active") return s;
					if (s.endDate && s.endDate < today) {
						return { ...s, status: "ended" as const, updatedAt: nowIso };
					}
					return { ...s, status: "ended" as const, endedEarlyAt: today, updatedAt: nowIso };
				});
				const pruned = pruneHistoricalSchedules(closed, today);
				if (pruned.length >= STUDY_MODE_SCHEDULES_MAX_COUNT) {
					throw new StudyModeError("Too many active schedules. Cancel an unused schedule first.");
				}
				writeStudyModes(db, { ...state, schedules: [...pruned, parsed.schedule] });
			}
		} else if (action === "schedule_mode") {
			if (data.kind !== "range" && data.kind !== "weekly") {
				throw new StudyModeError("Scheduled modes must use kind 'range' or 'weekly'.");
			}
			const pruned = pruneHistoricalSchedules(state.schedules, today);
			if (pruned.length >= STUDY_MODE_SCHEDULES_MAX_COUNT) {
				throw new StudyModeError("Too many active schedules. Cancel an unused schedule first.");
			}
			const parsed = parseStudyModeSchedule(
				{
					id: `sch_${randomUUID().replace(/-/g, "").slice(0, 12)}`,
					modeId: data.modeId,
					kind: data.kind,
					startDate: optionalDateField(data.startDate, "startDate"),
					endDate: optionalDateField(data.endDate, "endDate"),
					weekdays: data.weekdays,
					excludedDates: data.excludedDates ?? [],
					status: "active",
					linkedGoalId: optionalStringField(data.linkedGoalId, "linkedGoalId"),
					dailyGoalMinutesOverride: data.dailyGoalMinutesOverride,
					prioritySubjectsOverride: data.prioritySubjectsOverride,
					createdAt: nowIso,
					updatedAt: nowIso,
				},
				modeIds,
			);
			if (!parsed.ok) throw new StudyModeError(parsed.error);
			writeStudyModes(db, { ...state, schedules: [...pruned, parsed.schedule] });
		} else if (action === "update_schedule_exceptions") {
			const scheduleId = typeof data.scheduleId === "string" ? data.scheduleId.trim() : "";
			const existing = state.schedules.find((s) => s.id === scheduleId);
			if (!existing) throw new StudyModeError("Schedule not found.", 404);
			const parsed = parseStudyModeSchedule(
				{ ...existing, excludedDates: data.excludedDates, updatedAt: nowIso },
				modeIds,
			);
			if (!parsed.ok) throw new StudyModeError(parsed.error);
			writeStudyModes(db, {
				...state,
				schedules: state.schedules.map((s) => (s.id === scheduleId ? parsed.schedule : s)),
			});
		} else if (action === "end_active_early") {
			const scheduleId = typeof data.scheduleId === "string" ? data.scheduleId.trim() : "";
			const existing = state.schedules.find((s) => s.id === scheduleId);
			if (!existing) throw new StudyModeError("Schedule not found.", 404);
			const active = resolveActiveStudyMode(state, today);
			if (!active || active.schedule.id !== scheduleId) {
				throw new StudyModeError("Schedule is not currently active.");
			}
			const nextSchedules = state.schedules.map((s) => {
				if (s.id !== scheduleId) return s;
				if (s.kind === "weekly") {
					const excluded = s.excludedDates.includes(today) ? s.excludedDates : [...s.excludedDates, today].sort();
					return { ...s, excludedDates: excluded, updatedAt: nowIso };
				}
				return { ...s, status: "ended" as const, endedEarlyAt: today, updatedAt: nowIso };
			});
			writeStudyModes(db, { ...state, schedules: nextSchedules });
		} else if (action === "cancel_schedule") {
			const scheduleId = typeof data.scheduleId === "string" ? data.scheduleId.trim() : "";
			if (!state.schedules.some((s) => s.id === scheduleId)) throw new StudyModeError("Schedule not found.", 404);
			writeStudyModes(db, {
				...state,
				schedules: state.schedules.filter((s) => s.id !== scheduleId),
				dismissedReentryScheduleIds: state.dismissedReentryScheduleIds.filter((id) => id !== scheduleId),
			});
		} else if (action === "accept_exam_proposal") {
			const goalId = typeof data.goalId === "string" ? data.goalId.trim() : "";
			const goal = stores.goalsStore.getGoal(goalId);
			if (!goal || goal.status !== "active" || goal.kind !== "exam" || !goal.examDate) {
				throw new StudyModeError("Exam goal not available.", 404);
			}
			const startDate = optionalDateField(data.startDate, "startDate") ?? today;
			const endDate = optionalDateField(data.endDate, "endDate") ?? goal.examDate;
			const prioritySubjectsOverride =
				data.prioritySubjects !== undefined
					? data.prioritySubjects
					: goal.subject
						? [goal.subject]
						: undefined;
			if (data.prioritySubjects !== undefined && (!Array.isArray(data.prioritySubjects) || data.prioritySubjects.length === 0)) {
				throw new StudyModeError("Enter at least one valid priority subject.");
			}
			const pruned = pruneHistoricalSchedules(state.schedules, today);
			if (pruned.length >= STUDY_MODE_SCHEDULES_MAX_COUNT) {
				throw new StudyModeError("Too many active schedules. Cancel an unused schedule first.");
			}
			const parsed = parseStudyModeSchedule(
				{
					id: `sch_${randomUUID().replace(/-/g, "").slice(0, 12)}`,
					modeId: "exam_sprint",
					kind: "range",
					startDate,
					endDate,
					excludedDates: [],
					status: "active",
					linkedGoalId: goal.id,
					...(data.dailyGoalMinutes !== undefined ? { dailyGoalMinutesOverride: data.dailyGoalMinutes } : {}),
					...(prioritySubjectsOverride ? { prioritySubjectsOverride } : {}),
					createdAt: nowIso,
					updatedAt: nowIso,
				},
				modeIds,
			);
			if (!parsed.ok) throw new StudyModeError(parsed.error);
			const nextDismissed = { ...state.dismissedExamProposalGoalIds };
			delete nextDismissed[goal.id];
			writeStudyModes(db, {
				...state,
				schedules: [...pruned, parsed.schedule],
				dismissedExamProposalGoalIds: nextDismissed,
			});
		} else if (action === "dismiss_exam_proposal") {
			const goalId = typeof data.goalId === "string" ? data.goalId.trim() : "";
			const examDate = typeof data.examDate === "string" ? data.examDate.trim() : "";
			if (!goalId || !isValidDailyGoalDateKey(examDate)) {
				throw new StudyModeError("Valid goalId and examDate are required.");
			}
			writeStudyModes(db, {
				...state,
				dismissedExamProposalGoalIds: {
					...state.dismissedExamProposalGoalIds,
					[goalId]: examDate,
				},
			});
		} else if (action === "dismiss_reentry") {
			const scheduleId = typeof data.scheduleId === "string" ? data.scheduleId.trim() : "";
			if (!scheduleId) throw new StudyModeError("scheduleId is required.");
			const next = state.dismissedReentryScheduleIds.includes(scheduleId)
				? state.dismissedReentryScheduleIds
				: [...state.dismissedReentryScheduleIds, scheduleId];
			writeStudyModes(db, { ...state, dismissedReentryScheduleIds: next });
		} else {
			throw new StudyModeError("Unknown study mode action.");
		}

		emitAppDbEvent("daily-goal-changed", { targetChanged: true });
	});

	return getStudyModesOverview(now);
}
