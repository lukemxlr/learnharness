import assert from "node:assert/strict";
import { test } from "node:test";
import { planWeek } from "../src/core/weekly-plan.ts";

test("competing exams share the remaining D10 budget, respecting exceptions and reserved time", () => {
	const result = planWeek({
		availability: [60, 60, 30, 0, 0, 0, 0], daysOff: ["2027-01-05"],
		unit: 20, review: 10, mock: 30, deadlines: [],
	}, ["A", "B"].map(id => ({ id, title: id, examDate: "2027-01-07", minutes: 20 })),
		"2027-01-04", 45, 15);
	assert.deepEqual(result.days.map(day => day.remaining), [30, 0, 30, 0, 0, 0, 0]);
	assert.deepEqual(result.units.filter(u => u.date).map(u => [u.goalId, u.minutes]), [
		["A", 20], ["A", 10], ["B", 20], ["B", 10],
	]);
	assert.equal(result.units.filter(u => u.kind === "mock" && !u.date).length, 2);
	assert.match(result.conflicts.join(" "), /A.*B.*2027-01-07/);
	assert.match(result.conflicts.join(" "), /60 min/);
});

test("a submission keeps its last short unit before the deadline even without a daily target", () => {
	const result = planWeek({
		availability: [40, 40, 0, 0, 0, 0, 0], daysOff: [], unit: 20, review: 0, mock: 0,
		deadlines: [{ goalId: "B", date: "2027-01-05" }],
	}, ["A", "B"].map(id => ({ id, title: id, minutes: 35 })), "2027-01-04", null, 0);
	assert.deepEqual(result.units.map(u => [u.goalId, u.minutes, u.date]), [
		["B", 20, "2027-01-04"], ["B", 15, "2027-01-04"],
		["A", 20, "2027-01-05"], ["A", 15, "2027-01-05"],
	]);
	assert.deepEqual(result.conflicts, []);
});

test("undated goals still rotate by unit", () => {
	const result = planWeek({
		availability: [40, 40, 0, 0, 0, 0, 0], daysOff: [], unit: 20, review: 0, mock: 0, deadlines: [],
	}, ["A", "B"].map(id => ({ id, title: id, minutes: 35 })), "2027-01-04", null, 0);
	assert.deepEqual(result.units.map(u => u.goalId), ["A", "B", "A", "B"]);
});
