import { addDailyGoalDays } from "./daily-goal.ts";

export type WeekSettings = {
	availability: number[];
	daysOff: string[];
	unit: number;
	review: number;
	mock: number;
	deadlines: { goalId: string; date: string }[];
};
export type WeekGoal = { id: string; title: string; examDate?: string; minutes: number };
export type WeekUnit = { goalId: string; kind: "study" | "review" | "mock"; minutes: number; date: string | null };
export type WeekModeOverrides = { pausedDays?: string[]; dayTargets?: Record<string, number | null> };

export interface WeekView {
	today: string;
	target: number | null;
	learned: number;
	goals: WeekGoal[];
	revision: string | null;
	settings: WeekSettings | null;
	units: WeekUnit[];
	modeOverrides?: WeekModeOverrides;
}

export function planWeek(
	settings: WeekSettings,
	goals: WeekGoal[],
	today: string,
	target: number | null,
	learned: number,
	modeOverrides?: WeekModeOverrides,
) {
	const first = allocateWeek(settings, goals, today, target, learned, false, modeOverrides);
	if (!first.plan.missing) return first.plan;
	// The first deadline with a different shortfall decides. Keep the earliest schedule on ties.
	const packed = allocateWeek(settings, goals, today, target, learned, true, modeOverrides);
	for (const [i, shortfall] of first.shortfalls.entries()) {
		const alternative = packed.shortfalls[i]!;
		if (shortfall !== alternative) return alternative < shortfall ? packed.plan : first.plan;
	}
	return first.plan;
}

function allocateWeek(
	settings: WeekSettings,
	goals: WeekGoal[],
	today: string,
	target: number | null,
	learned: number,
	bestFit: boolean,
	modeOverrides?: WeekModeOverrides,
) {
	const mondayIndex = (new Date(today + "T12:00:00Z").getUTCDay() + 6) % 7;
	const pausedSet = new Set(modeOverrides?.pausedDays ?? []);
	const dayTargets = modeOverrides?.dayTargets ?? {};
	const days = Array.from({ length: 7 }, (_, index) => {
		const date = addDailyGoalDays(today, index);
		const isOff = settings.daysOff.includes(date) || pausedSet.has(date);
		const available = isOff ? 0 : settings.availability[(mondayIndex + index) % 7]!;
		const dayTarget = Object.hasOwn(dayTargets, date) ? dayTargets[date]! : target;
		const remaining = Math.max(0, Math.min(available, dayTarget ?? available) - (index ? 0 : learned));
		return { date, available, remaining };
	});
	const budget = days.map(day => day.remaining);
	const conflicts: string[] = [];
	const events = new Map<string, string[]>();
	const queue = goals.map(goal => {
		const due = settings.deadlines.find(item => item.goalId === goal.id)?.date;
		const dates = [goal.examDate, due].filter((date): date is string => !!date).sort();
		for (const date of new Set(dates)) {
			events.set(date, [...(events.get(date) ?? []), goal.title]);
		}
		return { goal, deadline: dates[0], left: goal.minutes || settings.unit };
	}).sort((a, b) => (a.deadline ?? "9999").localeCompare(b.deadline ?? "9999"));
	for (const [date, names] of events) {
		if (names.length > 1) conflicts.push(names.join(", ") + " share a deadline on " + date + ".");
	}
	const units: WeekUnit[] = [];
	const shortfalls: number[] = [];
	let missing = 0;
	function place(goalId: string, deadline: string | undefined, kind: WeekUnit["kind"], minutes: number) {
		if (!minutes) return;
		let index = -1;
		for (let i = 0; i < days.length; i++) {
			if (deadline && days[i]!.date >= deadline) break;
			if (budget[i]! < minutes) continue;
			if (index < 0 || budget[i]! < budget[index]!) index = i;
			if (!bestFit) break;
		}
		if (index < 0) missing += minutes;
		else budget[index]! -= minutes;
		units.push({ goalId, kind, minutes, date: days[index]?.date ?? null });
	}
	// Finish each deadline group before later goals can take its remaining slots.
	for (let start = 0; start < queue.length;) {
		let end = start + 1;
		while (end < queue.length && queue[end]!.deadline === queue[start]!.deadline) end++;
		const before = missing;
		const group = queue.slice(start, end);
		start = end;
		for (const { goal, deadline, left } of group) {
			place(goal.id, deadline, "study", Math.min(left, settings.unit));
			place(goal.id, deadline, "review", settings.review);
		}
		for (const { goal, deadline } of group) place(goal.id, deadline, "mock", settings.mock);
		for (const item of group) item.left -= settings.unit;
		while (group.some(item => item.left > 0)) {
			for (const item of group) {
				if (item.left <= 0) continue;
				place(item.goal.id, item.deadline, "study", Math.min(item.left, settings.unit));
				item.left -= settings.unit;
				// Estimates are not bounded. Avoid expanding more than a week of
				// unplaceable full units, but still try the final short segment.
				if (!units.at(-1)?.date && item.left > 7 * 1440) {
					const remainder = item.left % settings.unit;
					missing += item.left - remainder;
					item.left = remainder;
				}
			}
		}
		shortfalls.push(missing - before);
	}
	const deadlineConflicts = [...conflicts];
	if (missing) conflicts.push(missing + " min do not fit before the deadlines or within the week.");
	return { plan: { days, units, conflicts, deadlineConflicts, missing }, shortfalls };
}
