import {
	addDailyGoalDays, isValidDailyGoalDateKey, projectDailyLearningTimeSeries, projectDailyLearningTime, projectActivityEffort,
	recomputeAggregatesFromWatermarks, toDateKey, weekStartMon, weekdayIndexMon0,
	type ActivityKind, type ActivityInsightsPayload,
} from "../core/index.ts";
import { getActivityInsights, getOrBuildActivityIndex } from "./activity-index.ts";
import { collectActivityEstimate, dailyGoalTargetForDateResolver, projectionState } from "./daily-goal.ts";
import { stores } from "./stores.ts";

export function getProgressActivity(options: {
	from?: string; to?: string; rangeDays?: number; subjectFilter?: string | null; goalId?: string; kind?: ActivityKind;
} = {}): ActivityInsightsPayload {
	const now = new Date();
	const to = options.to ?? toDateKey(now);
	const from = options.from ?? addDailyGoalDays(to, 1 - (options.rangeDays ?? 365));
	if (!isValidDailyGoalDateKey(from) || !isValidDailyGoalDateKey(to) || from > to || to > addDailyGoalDays(from, 365)) {
		throw new RangeError("Choose a valid period of up to 366 days.");
	}
	const rangeDays = 1 + (Date.parse(to) - Date.parse(from)) / 86400000;
	const end = new Date(to + "T23:59:59.999");
	const { subjectFilter, goalId, kind } = options;
	const goals = stores.goalsStore.listGoals();
	const subjects = new Map(goals.map(g => [g.id, g.subject]));
	const matches = (k: ActivityKind, subject?: string) => (!kind || k === kind) &&
		(!subjectFilter || subjectFilter.trim().toLowerCase() === subject?.trim().toLowerCase());
	const state = projectionState();
	const allSubjects = state.entries.map(e => e.subject || subjects.get(e.goalId ?? ""));
	state.entries = state.entries.filter(e => matches(e.kind, e.subject || subjects.get(e.goalId ?? "")));
	if (!matches("timer", state.timer.subject || subjects.get(state.timer.goalId ?? ""))) state.timer = {status:"idle", segments:[]};
	const chats = new Set<string>(), exams = new Set<string>();
	const activity = collectActivityEstimate((k, subject, id, linkedGoal) => {
		if (!matches(k, subject) || (goalId && goalId !== linkedGoal)) return false;
		if (id) (k === "exam" ? exams : chats).add(id);
		return true;
	});
	const goalMinutesForDate = dailyGoalTargetForDateResolver();
	const times = projectDailyLearningTimeSeries({from, to, goalId, state, activity, nowMs: now.getTime(), goalMinutesForDate});
	const subjectOf = (item: {subject?: string; goalId?: string}) =>
		item.subject?.trim() || subjects.get(item.goalId ?? "") || "Unassigned";
	const entriesBySubject = new Map<string, typeof state.entries>();
	for (const entry of state.entries) {
		if (goalId && entry.goalId !== goalId) continue;
		const key = subjectOf(entry);
		const group = entriesBySubject.get(key) ?? [];
		group.push(entry);
		entriesBySubject.set(key,group);
	}
	const timerSubject = subjectOf(state.timer);
	if (state.timer.segments.length && !entriesBySubject.has(timerSubject)) entriesBySubject.set(timerSubject,[]);
	const source = getOrBuildActivityIndex();
	const index = recomputeAggregatesFromWatermarks({
		...source,
		sessionWatermarks: Object.fromEntries(Object.entries(source.sessionWatermarks).filter(([id]) => chats.has(id))),
		examSimWatermarks: Object.fromEntries(Object.entries(source.examSimWatermarks).filter(([id]) => exams.has(id))),
		flashcardsWatermark: !goalId && (!kind || kind === "cards") ? source.flashcardsWatermark : undefined,
	}, source.updatedAt);
	// The calendar is a slice of activity. It must not regrade the learner.
	const base = getActivityInsights({ rangeDays: 365, now });
	const evidence = stores.learnerStore.readEvidence().filter(e => {
		if (!goalId && !kind) return true;
		if ((e.chatId && chats.has(e.chatId)) || (e.examSimId && exams.has(e.examSimId))) return true;
		return !kind && e.goalId === goalId;
	});
	const effort = projectActivityEffort({index, evidence, competencies: [], rangeDays, subjectFilter, now: end});
	const weeks = new Map(effort.weeklyEffort.map(w => [w.weekStart, w]));
	for (const week of weeks.values()) week.bySubject = {};
	effort.weekdayMinutes.fill(0);
	let totalMinutes = 0, activeDays = 0;
	for (const [i, day] of effort.heatmapDays.entries()) {
		const time = times[i]!;
		const delta = time.totalMinutes - day.focusedMinutes;
		day.time = time;
		day.focusedMinutes = time.totalMinutes;
		day.durations = {};
		for (const id of day.sessionIds) day.durations[id] = index.sessionWatermarks[id]?.dayContributions[day.date]?.focusedMinutes ?? 0;
		for (const id of day.examSimIds ?? []) day.durations[id] = index.examSimWatermarks[id]?.minutes ?? 0;
		totalMinutes += time.totalMinutes;
		if (time.totalMinutes || day.flashcardReviews || day.practiceSolved) activeDays++;
		effort.weekdayMinutes[weekdayIndexMon0(day.date)]! += time.totalMinutes;
		const week = weeks.get(weekStartMon(day.date))!;
		week.totalMinutes += delta;
		if (delta || time.basis.externalMinutes || time.basis.timerMinutes || time.correctionMinutes) {
			const breakdown = new Map(Object.entries(day.bySubjectMinutes));
			for (const [label, entries] of entriesBySubject) {
				const logged = projectDailyLearningTime({
					date:day.date, goalId, nowMs:now.getTime(), activity:{intervals:[],untimed:[]},
					state:{...state, entries, timer:label === timerSubject ? state.timer : {status:"idle",segments:[]}},
				});
				const minutes = logged.timedMinutes + logged.untimedMinutes + logged.correctionMinutes;
				if (minutes) breakdown.set(label,(breakdown.get(label) ?? 0)+minutes);
			}
			// Overlapping subjects have no unique attribution. Never count that time twice.
			const positive = [...breakdown].filter(([,minutes])=>minutes>0);
			const sum = positive.reduce((n,[,minutes])=>n+minutes,0);
			day.bySubjectMinutes = !time.totalMinutes ? {} : subjectFilter ? {[subjectFilter]:time.totalMinutes}
				: sum === time.totalMinutes ? Object.fromEntries(positive)
				: {[positive.length === 1 ? positive[0]![0] : "Combined time"]: time.totalMinutes};
		}
		for (const [label, minutes] of Object.entries(day.bySubjectMinutes)) {
			week.bySubject[label] = (week.bySubject[label] ?? 0) + minutes;
		}
	}
	return {
		...base, ...effort, goals: goals.map(({id,title}) => ({id,title})),
		subjects: [...new Set([...base.subjects, ...subjects.values(), ...allSubjects.filter((s): s is string => !!s)])].sort(),
		summary: {...base.summary, ...effort.summary, totalMinutes, activeDays},
		sessionTitles: Object.fromEntries(Object.entries(base.sessionTitles ?? {}).filter(([id]) => chats.has(id))),
		examSimTitles: Object.fromEntries(Object.entries(base.examSimTitles ?? {}).filter(([id]) => exams.has(id))),
	};
}
