import { z } from "zod";
import { toDateKey } from "../core/activity/index-model.ts";
import { planWeek, type WeekView } from "../core/weekly-plan.ts";
import { computeWeekModeOverrides } from "../core/learner/study-modes.ts";
import { PERSONAL_PROFILE_DAILY_GOAL_MIN, PERSONAL_PROFILE_DAILY_GOAL_MAX } from "../core/learner/personal-profile.ts";
import { getAppDb, withAppTransaction } from "../store/sqlite/db.ts";
import { date, readWeek, saveWeek, settingsSchema, unitsSchema } from "../store/sqlite/weekly-plan.ts";
import { getDailyLearningTime, setDailyGoalMinutes } from "./daily-goal.ts";
import { getPersonalProfile } from "./personal-profile.ts";
import { getStudyModesState } from "./study-modes.ts";
import { stores } from "./stores.ts";

export function getWeek(): WeekView {
	const plan = readWeek(getAppDb());
	const today = toDateKey(new Date());
	const { totalMinutes: learned } = getDailyLearningTime({ date: today });
	// Keep D04's editable target bound to the normal profile so temporary study-mode overlays never overwrite it.
	const target = getPersonalProfile().preferences.dailyGoalMinutes ?? null;
	const modeOverrides = computeWeekModeOverrides(getStudyModesState(), today);
	const goals = stores.goalsStore.listGoals().filter(goal => goal.status === "active")
		.map(({ id, title, examDate, nodes }) => ({
			id, title, examDate, minutes: nodes.reduce((sum, node) => sum + Math.max(0, Math.round(node.estimatedMinutes)), 0),
		}));
	const active = new Set(goals.map(goal => goal.id));
	return {
		today, target, learned, goals, // Filtering archived goals changes the meaning of the displayed move index.
		revision: plan ? JSON.stringify([plan.updatedAt, [...active].sort()]) : null,
		settings: plan ? { ...plan.settings, deadlines: plan.settings.deadlines.filter(d => active.has(d.goalId)) } : null,
		units: plan?.units.filter(unit => active.has(unit.goalId)) ?? [],
		...(modeOverrides.pausedDays || modeOverrides.dayTargets ? { modeOverrides } : {}),
	};
}

const target = z.int().min(PERSONAL_PROFILE_DAILY_GOAL_MIN).max(PERSONAL_PROFILE_DAILY_GOAL_MAX).nullable();
const change = z.discriminatedUnion("action", [z.strictObject({
	action: z.literal("accept"), revision: z.string().nullable(), today: date,
	previousTarget: target, target, settings: settingsSchema, units: unitsSchema,
}), z.strictObject({
	action: z.literal("move"), revision: z.string(), today: date, index: z.int().nonnegative(),
	goalId: z.string(), date: date.nullable(),
})]);

export function changeWeek(body: unknown) {
	const result = change.safeParse(body);
	if (!result.success) return 400;
	const input = result.data;
	return withAppTransaction(db => {
		const view = getWeek();
		if (input.revision !== view.revision || input.today !== view.today) return 409;
		const plan = readWeek(db);
		if (input.action === "move") {
			const unit = plan?.units.filter(u => view.goals.some(g => g.id === u.goalId))[input.index];
			if (!plan || !unit || unit.goalId !== input.goalId) return 409;
			if (input.date) {
				const goal = view.goals.find(g => g.id === unit.goalId)!;
				const due = plan.settings.deadlines.find(d => d.goalId === goal.id)?.date;
				const day = planWeek(plan.settings, [], view.today, view.target, view.learned, view.modeOverrides).days.find(d => d.date === input.date);
				const used = view.units.reduce((sum, u, i) => sum + (i !== input.index && u.date === input.date ? u.minutes : 0), 0);
				if (!day || used + unit.minutes > day.remaining || (due && day.date >= due) ||
					(goal.examDate && day.date >= goal.examDate)) return 400;
			}
			unit.date = input.date;
			saveWeek(db, plan, plan.updatedAt);
			return 200;
		}
		if (input.previousTarget !== view.target) return 409;
		if (input.settings.deadlines.some(d => !view.goals.some(goal => goal.id === d.goalId))) return 400;
		const expected = planWeek(input.settings, view.goals, view.today, input.target, view.learned, view.modeOverrides);
		if (JSON.stringify(input.units) !== JSON.stringify(expected.units)) return 409;
		if (input.target !== input.previousTarget) {
			setDailyGoalMinutes(input.target);
		}
		saveWeek(db, { settings: input.settings, units: input.units }, plan?.updatedAt ?? null);
		return 200;
	});
}
