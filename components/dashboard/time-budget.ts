import type { TimeBudget } from "@/src/core";

export function timeBudgetLabel(budget: TimeBudget): string {
	return budget === "unlimited" ? "No time limit" : `${budget} min`;
}

export function timeBudgetPhrase(budget: TimeBudget): string {
	return budget === "unlimited" ? "no time limit" : `${budget} ${budget === 1 ? "minute" : "minutes"}`;
}
