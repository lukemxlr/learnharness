import type { GoalWithReadiness } from "../contracts/goals.ts";

export const coachTopics = {
	priority: "Priorities", gaps: "Knowledge gaps", review: "Review", time: "Time planning",
	exam: "Exam preparation", goals: "Realistic goals", progress: "Progress",
};
type Topic = keyof typeof coachTopics;
export interface CoachPreferences {
	mode: "quiet" | "balanced" | "active";
	topics: Topic[];
}
export const coachDefaults: CoachPreferences = { mode: "balanced", topics: Object.keys(coachTopics) as Topic[] };

export function isCoachPreferences(value: unknown): value is CoachPreferences {
	const p = value as Partial<CoachPreferences> | null;
	return !!p && (p.mode === "quiet" || p.mode === "balanced" || p.mode === "active") &&
		Array.isArray(p.topics) && new Set(p.topics).size === p.topics.length && p.topics.every(t => typeof t === "string" && Object.hasOwn(coachTopics, t));
}

export function coachHints({goal, readiness: r}: GoalWithReadiness, requested: boolean) {
	const prefs = goal.coachPreferences ?? coachDefaults;
	const hints: { topic: Topic; text: string }[] = [];
	if (!requested && prefs.mode === "quiet") return hints;
	const add = (topic: Topic, text: string, important = false) => {
		if (prefs.topics.includes(topic) && (important || requested || prefs.mode === "active")) hints.push({topic, text});
	};
	const d = r.dimensions;
	const next = goal.nodes.find(n => n.id === r.nextRecommendedNodeId);
	if (next) add("priority", next.title + " · " + r.nextRecommendedReason);
	if (d.activeWatchpoints.count) add("gaps", "Open difficulties · " + d.activeWatchpoints.criticalTitles.join(", ") + " (" + d.activeWatchpoints.count + ")", true);
	const due = r.dueCounts.blindRetest + r.dueCounts.refresh;
	if (due) add("review", "Due for review · " + due, true);
	if (next?.estimatedMinutes) add("time", next.title + " · " + next.estimatedMinutes + " min estimated");
	if (goal.examDate && d.scopeCoverage.untestedTitles.length) add("exam", "Untested before " + goal.examDate + " · " + d.scopeCoverage.untestedTitles.join(", "), r.daysRemaining !== null && r.daysRemaining <= 7);
	if (!goal.nodes.length) add("goals", "Choose a first topic to make this goal actionable.");
	else if (next) add("goals", "Focus on one topic first · " + next.title);
	if (d.independentMastery.consolidated) add("progress", "Consolidated topics · " + d.independentMastery.consolidated);
	return hints;
}
