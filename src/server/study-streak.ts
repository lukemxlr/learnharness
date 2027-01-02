import { randomUUID } from "node:crypto";
import { toDateKey } from "../core/activity/index-model.ts";
import { addDailyGoalDays, projectDailyLearningTimeSeries } from "../core/daily-goal.ts";
import { errorRecovery, isIndependentUnassistedProof, resolveLearnerSettings } from "../core/learner/status.ts";
import { milestoneProgress } from "../core/goals/milestones.ts";
import {
	computeAchievementsOverview,
	computeStudyStreak,
	earliestDateKey,
	expandDateRangeChunks,
	parseCustomActivityMilestone,
	parseStudyStreakRules,
	STUDY_STREAK_CUSTOM_MILESTONES_MAX,
	type AchievementMetrics,
	type StreakDayInput,
	type StudyStreakOverview,
	type StudyStreakState,
} from "../core/learner/study-streak.ts";
import { emitAppDbEvent, withAppReadTransaction, withAppTransaction } from "../store/sqlite/db.ts";
import { readStudyModes } from "../store/sqlite/study-modes.ts";
import { readStudyStreak, writeStudyStreak } from "../store/sqlite/study-streak.ts";
import { readWeek } from "../store/sqlite/weekly-plan.ts";
import { getOrBuildActivityIndex } from "./activity-index.ts";
import { collectActivityEstimate, dailyGoalTargetForDateResolver, projectionState } from "./daily-goal.ts";
import { listErrorNotes } from "./error-notes.ts";
import { getLearnerMemorySnapshot } from "./learner-memory.ts";
import { effectiveSettings, stores } from "./stores.ts";

export class StudyStreakError extends Error {
	constructor(
		message: string,
		readonly status: 400 | 404 = 400,
	) {
		super(message);
		this.name = "StudyStreakError";
	}
}

export function getStudyStreakState(): StudyStreakState {
	return withAppReadTransaction((db) => readStudyStreak(db));
}

function collectStreakDaysAndTotals(now: Date): {
	today: string;
	days: StreakDayInput[];
	totalActiveDays: number;
	totalMinutes: number;
	subjectMinutes: Record<string, number>;
} {
	const today = toDateKey(now);
	const nowMs = now.getTime();
	const dailyState = projectionState(today);
	const internalDailyState = {
		...dailyState,
		entries: dailyState.entries.filter((e) => e.kind !== "external"),
	};
	const activity = collectActivityEstimate();
	const index = getOrBuildActivityIndex();
	const goalMinutesForDate = dailyGoalTargetForDateResolver();

	const earliestFromIndex = Object.keys(index.days);
	const earliestFromEntries = dailyState.entries.flatMap((e) =>
		e.kind === "timer"
			? e.segments.map((seg) => toDateKey(new Date(seg.startAt)))
			: [e.date],
	);
	const defaultStart = addDailyGoalDays(today, -364);
	const floorStart = addDailyGoalDays(today, -365 * 4);
	const rawStart = earliestDateKey([...earliestFromIndex, ...earliestFromEntries], defaultStart);
	const from = rawStart < floorStart ? floorStart : rawStart;

	const days: StreakDayInput[] = [];
	const netTimerByDate = new Map<string, number>();
	const chunks = expandDateRangeChunks(from, today, 365);
	for (const chunk of chunks) {
		const fullSeries = projectDailyLearningTimeSeries({
			from: chunk.from,
			to: chunk.to,
			state: dailyState,
			activity,
			nowMs,
			goalMinutesForDate,
		});
		const internalSeries = projectDailyLearningTimeSeries({
			from: chunk.from,
			to: chunk.to,
			state: internalDailyState,
			activity,
			nowMs,
			goalMinutesForDate,
		});
		for (let i = 0; i < fullSeries.length; i++) {
			const full = fullSeries[i]!;
			const internal = internalSeries[i]!;
			const idxDay = index.days[full.date];
			const netTimer = Math.max(
				0,
				full.totalMinutes - full.basis.estimatedMinutes - full.basis.externalMinutes - full.correctionMinutes,
			);
			if (netTimer > 0) netTimerByDate.set(full.date, netTimer);
			days.push({
				date: full.date,
				totalMinutes: full.totalMinutes,
				internalMinutes: internal.totalMinutes,
				externalMinutes: full.basis.externalMinutes,
				goalMinutes: full.goalMinutes,
				goalReached: full.goalReached,
				practiceSolved: idxDay?.practiceSolved ?? 0,
				flashcardReviews: idxDay?.flashcardReviews ?? 0,
			});
		}
	}

	let totalActiveDays = 0;
	let totalMinutes = 0;
	for (const d of days) {
		totalMinutes += d.totalMinutes;
		if (d.totalMinutes > 0 || d.practiceSolved > 0 || d.flashcardReviews > 0) {
			totalActiveDays++;
		}
	}

	// Aggregate per-subject minutes across activity index + external/correction entries + non-overlapping timer minutes.
	const goalsById = new Map(stores.goalsStore.listGoals().map((g) => [g.id, g]));
	const subjectMinutes: Record<string, number> = {};
	for (const dayBucket of Object.values(index.days)) {
		for (const [subj, mins] of Object.entries(dayBucket.bySubjectMinutes)) {
			if (!subj.trim() || mins <= 0) continue;
			subjectMinutes[subj] = (subjectMinutes[subj] ?? 0) + mins;
		}
	}
	const timerRawByDate = new Map<string, Array<{ subj: string; minutes: number }>>();
	for (const entry of dailyState.entries) {
		const subj = entry.subject?.trim() || (entry.goalId ? goalsById.get(entry.goalId)?.subject?.trim() : undefined);
		if (!subj) continue;
		if (entry.kind === "correction") {
			subjectMinutes[subj] = Math.max(0, (subjectMinutes[subj] ?? 0) + entry.minutes);
		} else if (entry.kind === "external" && entry.minutes > 0) {
			subjectMinutes[subj] = (subjectMinutes[subj] ?? 0) + entry.minutes;
		} else if (entry.kind === "timer") {
			for (const seg of entry.segments) {
				if (!seg.endAt) continue;
				const mins = Math.max(0, Math.round((Date.parse(seg.endAt) - Date.parse(seg.startAt)) / 60_000));
				if (mins <= 0) continue;
				const segDate = toDateKey(new Date(seg.startAt));
				const list = timerRawByDate.get(segDate) ?? [];
				list.push({ subj, minutes: mins });
				timerRawByDate.set(segDate, list);
			}
		}
	}
	for (const [date, list] of timerRawByDate) {
		const budget = netTimerByDate.get(date) ?? 0;
		const totalRaw = list.reduce((s, item) => s + item.minutes, 0);
		if (budget <= 0 || totalRaw <= 0) continue;
		const scale = Math.min(1, budget / totalRaw);
		for (const item of list) {
			subjectMinutes[item.subj] = (subjectMinutes[item.subj] ?? 0) + Math.round(item.minutes * scale);
		}
	}

	return { today, days, totalActiveDays, totalMinutes, subjectMinutes };
}

function collectAchievementMetrics(
	now: Date,
	streak: { currentStreak: number; bestStreak: number },
	totals: { totalActiveDays: number; totalMinutes: number; subjectMinutes: Record<string, number> },
): AchievementMetrics {
	const memory = getLearnerMemorySnapshot(now);
	const canonical = new Map(Object.entries(memory.canonicalCompetencyIds ?? {}));
	const learnerSettings = resolveLearnerSettings(effectiveSettings().learner);

	const consolidatedCompetencies = memory.competencies.filter(
		(c) => !c.archived && !c.mergedIntoId && c.state.masteryStatus === "consolidated",
	).length;
	const independentProofs = memory.evidence.filter((e) => isIndependentUnassistedProof(e)).length;

	// E04 confirmed overcome errors (2+ separated independent proofs)
	const errorOrigins = new Set(listErrorNotes().map((n) => n.evidenceId).filter(Boolean));
	let overcomeErrors = 0;
	const countedSources = new Set<string>();
	for (const wp of memory.watchpoints) {
		if (wp.status === "dismissed") continue;
		const rec = errorRecovery(wp, memory.evidence, learnerSettings.consolidationMinGapHours, canonical);
		if (rec && rec.proofs.length >= 2) {
			overcomeErrors++;
			countedSources.add(wp.id);
		}
	}
	for (const ev of memory.evidence) {
		if (!errorOrigins.has(ev.id) || countedSources.has(ev.id)) continue;
		const rec = errorRecovery(ev, memory.evidence, learnerSettings.consolidationMinGapHours, canonical);
		if (rec && rec.proofs.length >= 2) {
			overcomeErrors++;
			countedSources.add(ev.id);
		}
	}

	const completedPracticeExams = stores.examSimStore
		.listSimulations()
		.filter((s) => s.status === "submitted" || s.status === "graded").length;

	const goals = stores.goalsStore.listGoals();
	const completedGoals = goals.filter((goal) => {
		if (goal.status === "completed") return true;
		if (goal.status !== "active") return false;
		const prog = milestoneProgress(goal, memory.evidence, effectiveSettings().learner, canonical);
		return prog.percent === 100 && prog.total > 0;
	}).length;

	return {
		currentStreak: streak.currentStreak,
		bestStreak: streak.bestStreak,
		totalActiveDays: totals.totalActiveDays,
		totalMinutes: totals.totalMinutes,
		subjectMinutes: totals.subjectMinutes,
		consolidatedCompetencies,
		overcomeErrors,
		independentProofs,
		completedPracticeExams,
		completedGoals,
	};
}

export function getStudyStreakOverview(now = new Date()): StudyStreakOverview {
	const nowIso = now.toISOString();
	const { state: initialState, studyModes, plannedDaysOff } = withAppReadTransaction((db) => {
		const weekPlan = readWeek(db);
		return {
			state: readStudyStreak(db),
			studyModes: readStudyModes(db),
			plannedDaysOff: new Set(weekPlan?.settings.daysOff ?? []),
		};
	});

	const totals = collectStreakDaysAndTotals(now);
	const streak = computeStudyStreak({
		days: totals.days,
		rules: initialState.rules,
		studyModes,
		plannedDaysOff,
		today: totals.today,
	});
	const metrics = collectAchievementMetrics(now, streak, totals);
	const firstEval = computeAchievementsOverview({ state: initialState, metrics });

	// Record any brand-new reached milestone IDs once so recalculations, vacations, or retroactive corrections
	// never produce duplicate congratulations.
	let finalState = initialState;
	if (firstEval.newlyAchievedIds.length > 0) {
		finalState = withAppTransaction((db) => {
			const fresh = readStudyStreak(db);
			const nextCelebrated = { ...fresh.celebratedMilestones };
			let changed = false;
			for (const id of firstEval.newlyAchievedIds) {
				if (nextCelebrated[id]) continue;
				nextCelebrated[id] = fresh.rules.celebrationsEnabled
					? { reachedAt: nowIso }
					: { reachedAt: nowIso, dismissedAt: nowIso };
				changed = true;
			}
			if (!changed) return fresh;
			return writeStudyStreak(db, { ...fresh, celebratedMilestones: nextCelebrated }, nowIso);
		});
	}

	const finalEval = computeAchievementsOverview({ state: finalState, metrics });
	return {
		today: totals.today,
		state: finalState,
		streak,
		metrics,
		milestones: finalEval.milestones,
		pendingCelebrations: finalEval.pendingCelebrations,
	};
}

export function mutateStudyStreak(raw: unknown, now = new Date()): StudyStreakOverview {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		throw new StudyStreakError("Invalid study streak request.");
	}
	const data = raw as Record<string, unknown>;
	const action = data.action;
	const nowIso = now.toISOString();

	withAppTransaction((db) => {
		const state = readStudyStreak(db);

		if (action === "update_rules") {
			if (!data.rules || typeof data.rules !== "object" || Array.isArray(data.rules)) {
				throw new StudyStreakError("rules object is required.");
			}
			const patch = data.rules as Record<string, unknown>;
			const merged = {
				...state.rules,
				...(patch.minMinutesPerDay !== undefined ? { minMinutesPerDay: patch.minMinutesPerDay } : {}),
				...(patch.targetDaysPerWeek !== undefined ? { targetDaysPerWeek: patch.targetDaysPerWeek } : {}),
				...(patch.restWeekdays !== undefined ? { restWeekdays: patch.restWeekdays } : {}),
				...(patch.includeExternalTime !== undefined ? { includeExternalTime: patch.includeExternalTime } : {}),
				...(patch.requireDailyGoal !== undefined ? { requireDailyGoal: patch.requireDailyGoal } : {}),
				...(patch.celebrationsEnabled !== undefined ? { celebrationsEnabled: patch.celebrationsEnabled } : {}),
				...(patch.animationsEnabled !== undefined ? { animationsEnabled: patch.animationsEnabled } : {}),
			};
			const parsed = parseStudyStreakRules(merged);
			if (!parsed.ok) throw new StudyStreakError(parsed.error);
			writeStudyStreak(db, { ...state, rules: parsed.rules }, nowIso);
		} else if (action === "add_custom_milestone") {
			if (state.customMilestones.length >= STUDY_STREAK_CUSTOM_MILESTONES_MAX) {
				throw new StudyStreakError(`At most ${STUDY_STREAK_CUSTOM_MILESTONES_MAX} custom milestones are supported.`);
			}
			const parsed = parseCustomActivityMilestone({
				id: `cm_${randomUUID().replace(/-/g, "").slice(0, 12)}`,
				title: data.title,
				category: data.category,
				metric: data.metric,
				target: data.target,
				subject: data.subject,
				createdAt: nowIso,
			});
			if (!parsed.ok) throw new StudyStreakError(parsed.error);
			writeStudyStreak(
				db,
				{ ...state, customMilestones: [...state.customMilestones, parsed.milestone] },
				nowIso,
			);
		} else if (action === "delete_custom_milestone") {
			const rawId = typeof data.id === "string" ? data.id.trim() : "";
			const id = rawId.startsWith("custom:") ? rawId.slice("custom:".length) : rawId;
			if (!id || !state.customMilestones.some((m) => m.id === id)) {
				throw new StudyStreakError("Custom milestone not found.", 404);
			}
			writeStudyStreak(
				db,
				{ ...state, customMilestones: state.customMilestones.filter((m) => m.id !== id) },
				nowIso,
			);
		} else if (action === "dismiss_celebration") {
			const milestoneId = typeof data.milestoneId === "string" ? data.milestoneId.trim() : "";
			if (!milestoneId) throw new StudyStreakError("milestoneId is required.");
			const existing = state.celebratedMilestones[milestoneId];
			if (!existing) throw new StudyStreakError("Celebration not found.", 404);
			const nextCelebrated = {
				...state.celebratedMilestones,
				[milestoneId]: {
					...existing,
					dismissedAt: existing.dismissedAt ?? nowIso,
				},
			};
			writeStudyStreak(db, { ...state, celebratedMilestones: nextCelebrated }, nowIso);
		} else if (action === "dismiss_all_celebrations") {
			const nextCelebrated = { ...state.celebratedMilestones };
			for (const [id, rec] of Object.entries(nextCelebrated)) {
				if (!rec.dismissedAt) {
					nextCelebrated[id] = { ...rec, dismissedAt: nowIso };
				}
			}
			writeStudyStreak(db, { ...state, celebratedMilestones: nextCelebrated }, nowIso);
		} else {
			throw new StudyStreakError("Unknown study streak action.");
		}

		emitAppDbEvent("daily-goal-changed", { targetChanged: false });
	});

	return getStudyStreakOverview(now);
}
