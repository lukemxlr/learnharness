import { randomUUID } from "node:crypto";
import { toDateKey } from "../core/activity/index-model.ts";
import { addDailyGoalDays, projectDailyLearningTime, projectDailyLearningTimeSeries } from "../core/daily-goal.ts";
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

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const ALLOWED_RULE_KEYS = new Set([
	"minMinutesPerDay",
	"targetDaysPerWeek",
	"restWeekdays",
	"includeExternalTime",
	"requireDailyGoal",
	"celebrationsEnabled",
	"animationsEnabled",
]);

function assertAllowedKeys(obj: Record<string, unknown>, allowed: ReadonlySet<string>, context: string) {
	for (const key of Object.keys(obj)) {
		if (!allowed.has(key)) {
			throw new StudyStreakError(`Unknown ${context} field: ${key}`);
		}
	}
}

function addLocalDatesBetween(startMs: number, endMs: number, today: string, target: Set<string>) {
	if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) return;
	let cursor = toDateKey(new Date(startMs));
	const last = toDateKey(new Date(endMs));
	const cap = last < today ? last : today;
	let guard = 0;
	while (cursor <= cap && guard < 366) {
		target.add(cursor);
		if (cursor >= cap) break;
		cursor = addDailyGoalDays(cursor, 1);
		guard++;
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

	// Aggregate exact per-subject minutes up to `today` using projectDailyLearningTime so timed overlaps are
	// deduplicated, midnight-crossing timers span both days accurately, and future entries (> today) never count.
	const goalsById = new Map(stores.goalsStore.listGoals().map((g) => [g.id, g]));
	const subjectDisplayNames = new Map<string, string>();
	const subjectDates = new Map<string, Set<string>>();
	const registerSubjectDate = (rawSubject: string | undefined, dateKey: string) => {
		const trimmed = rawSubject?.trim();
		if (!trimmed || dateKey > today) return;
		const key = trimmed.toLowerCase();
		if (!subjectDisplayNames.has(key)) subjectDisplayNames.set(key, trimmed);
		let set = subjectDates.get(key);
		if (!set) {
			set = new Set<string>();
			subjectDates.set(key, set);
		}
		set.add(dateKey);
	};
	const entrySubject = (entry: { subject?: string; goalId?: string | null }) =>
		entry.subject?.trim() || (entry.goalId ? goalsById.get(entry.goalId)?.subject?.trim() : undefined);

	for (const [dateKey, dayBucket] of Object.entries(index.days)) {
		if (dateKey > today) continue;
		for (const [subj, mins] of Object.entries(dayBucket.bySubjectMinutes)) {
			if (mins > 0) registerSubjectDate(subj, dateKey);
		}
	}
	for (const entry of dailyState.entries) {
		const subj = entrySubject(entry);
		if (!subj) continue;
		if (entry.kind === "timer") {
			const key = subj.toLowerCase();
			if (!subjectDisplayNames.has(key)) subjectDisplayNames.set(key, subj);
			let set = subjectDates.get(key);
			if (!set) {
				set = new Set<string>();
				subjectDates.set(key, set);
			}
			for (const seg of entry.segments) {
				if (!seg.endAt) continue;
				addLocalDatesBetween(Date.parse(seg.startAt), Date.parse(seg.endAt), today, set);
			}
		} else {
			if (entry.date <= today) registerSubjectDate(subj, entry.date);
			if (entry.kind === "external" && entry.startTime) {
				const nextDay = addDailyGoalDays(entry.date, 1);
				if (nextDay <= today) registerSubjectDate(subj, nextDay);
			}
		}
	}
	if (dailyState.timer.segments.length > 0) {
		const timerSubj = entrySubject(dailyState.timer);
		if (timerSubj) {
			const key = timerSubj.toLowerCase();
			if (!subjectDisplayNames.has(key)) subjectDisplayNames.set(key, timerSubj);
			let set = subjectDates.get(key);
			if (!set) {
				set = new Set<string>();
				subjectDates.set(key, set);
			}
			for (const seg of dailyState.timer.segments) {
				const endMs = seg.endAt ? Date.parse(seg.endAt) : nowMs;
				addLocalDatesBetween(Date.parse(seg.startAt), endMs, today, set);
			}
		}
	}

	const subjectMinutes: Record<string, number> = {};
	for (const [subjKey, dates] of subjectDates) {
		if (dates.size === 0) continue;
		const displayName = subjectDisplayNames.get(subjKey)!;
		const subjectEntries = dailyState.entries.filter((e) => entrySubject(e)?.toLowerCase() === subjKey);
		const timerMatches = entrySubject(dailyState.timer)?.toLowerCase() === subjKey;
		const subjectDailyState = {
			...dailyState,
			entries: subjectEntries,
			timer: timerMatches ? dailyState.timer : { status: "idle" as const, segments: [] },
		};
		const subjectActivity = collectActivityEstimate((_, s) => s.trim().toLowerCase() === subjKey);
		let total = 0;
		for (const dateKey of dates) {
			const projected = projectDailyLearningTime({
				date: dateKey,
				state: subjectDailyState,
				activity: subjectActivity,
				nowMs,
			});
			total += projected.totalMinutes;
		}
		if (total > 0) subjectMinutes[displayName] = total;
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

	// Record any brand-new reached milestone IDs once AND close any un-dismissed celebrations that dropped
	// below threshold (e.g. after retroactive deletion) so re-crossing never triggers a duplicate congratulation.
	let finalState = initialState;
	if (firstEval.newlyAchievedIds.length > 0 || firstEval.droppedPendingIds.length > 0) {
		finalState = withAppTransaction((db) => {
			const fresh = readStudyStreak(db);
			const nextCelebrated = { ...fresh.celebratedMilestones };
			let changed = false;
			for (const id of firstEval.newlyAchievedIds) {
				if (Object.prototype.hasOwnProperty.call(nextCelebrated, id)) continue;
				nextCelebrated[id] = fresh.rules.celebrationsEnabled
					? { reachedAt: nowIso }
					: { reachedAt: nowIso, dismissedAt: nowIso };
				changed = true;
			}
			for (const id of firstEval.droppedPendingIds) {
				if (!Object.prototype.hasOwnProperty.call(nextCelebrated, id)) continue;
				const rec = nextCelebrated[id]!;
				if (!rec.dismissedAt) {
					nextCelebrated[id] = { ...rec, dismissedAt: nowIso };
					changed = true;
				}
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
			assertAllowedKeys(data, new Set(["action", "rules"]), "request");
			if (!data.rules || typeof data.rules !== "object" || Array.isArray(data.rules)) {
				throw new StudyStreakError("rules object is required.");
			}
			const patch = data.rules as Record<string, unknown>;
			assertAllowedKeys(patch, ALLOWED_RULE_KEYS, "rules");
			if (Object.keys(patch).length === 0) {
				throw new StudyStreakError("At least one streak rule field is required.");
			}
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
			assertAllowedKeys(data, new Set(["action", "title", "category", "metric", "target", "subject"]), "request");
			if (state.customMilestones.length >= STUDY_STREAK_CUSTOM_MILESTONES_MAX) {
				throw new StudyStreakError(`At most ${STUDY_STREAK_CUSTOM_MILESTONES_MAX} custom milestones are supported.`);
			}
			const parsed = parseCustomActivityMilestone({
				id: `cm_${randomUUID().replace(/-/g, "").slice(0, 12)}`,
				title: data.title,
				category: data.category,
				metric: data.metric,
				target: data.target,
				...(data.subject !== undefined ? { subject: data.subject } : {}),
				createdAt: nowIso,
			});
			if (!parsed.ok) throw new StudyStreakError(parsed.error);
			writeStudyStreak(
				db,
				{ ...state, customMilestones: [...state.customMilestones, parsed.milestone] },
				nowIso,
			);
		} else if (action === "delete_custom_milestone") {
			assertAllowedKeys(data, new Set(["action", "id"]), "request");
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
			assertAllowedKeys(data, new Set(["action", "milestoneId"]), "request");
			const milestoneId = typeof data.milestoneId === "string" ? data.milestoneId.trim() : "";
			if (!milestoneId || FORBIDDEN_KEYS.has(milestoneId)) {
				throw new StudyStreakError("Invalid milestoneId.");
			}
			if (!Object.prototype.hasOwnProperty.call(state.celebratedMilestones, milestoneId)) {
				throw new StudyStreakError("Celebration not found.", 404);
			}
			const existing = state.celebratedMilestones[milestoneId]!;
			const nextCelebrated = {
				...state.celebratedMilestones,
				[milestoneId]: {
					...existing,
					dismissedAt: existing.dismissedAt ?? nowIso,
				},
			};
			writeStudyStreak(db, { ...state, celebratedMilestones: nextCelebrated }, nowIso);
		} else if (action === "dismiss_all_celebrations") {
			assertAllowedKeys(data, new Set(["action"]), "request");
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
