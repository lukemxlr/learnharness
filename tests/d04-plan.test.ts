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

test("a short remainder fits even when two full units cannot", () => {
	const result = planWeek({
		availability: [10, 0, 0, 0, 0, 0, 0], daysOff: [], unit: 25, review: 0, mock: 0, deadlines: [],
	}, [{ id: "A", title: "A", minutes: 60 }], "2027-01-04", null, 0);
	assert.deepEqual(result.units.map(u => [u.minutes, u.date]), [[25, null], [25, null], [10, "2027-01-04"]]);
	assert.match(result.conflicts.join(" "), /50 min/);
});

test("leave the only long slot for a practice exam", () => {
	const result = planWeek({
		availability: [30, 25, 0, 0, 0, 0, 0], daysOff: [], unit: 25, review: 0, mock: 30, deadlines: [],
	}, [{ id: "A", title: "A", minutes: 25 }], "2027-01-04", null, 0);
	assert.equal(result.units.find(u => u.kind === "mock")?.date, "2027-01-04");
	assert.equal(result.units.find(u => u.kind === "study")?.date, "2027-01-05");
	assert.deepEqual(result.conflicts, []);
});

test("a later exam cannot displace a feasible earlier practice exam to save five minutes overall", () => {
	const settings = {
		availability: [30, 20, 0, 0, 0, 0, 0], daysOff: [], unit: 10, review: 15, mock: 20, deadlines: [],
	};
	const early = { id: "A", title: "A", minutes: 10, examDate: "2027-01-06" };
	const later = { id: "B", title: "B", minutes: 10, examDate: "2027-01-07" };
	const alone = planWeek(settings, [early], "2027-01-04", null, 0);
	assert.equal(alone.missing, 0);
	const combined = planWeek(settings, [later, early], "2027-01-04", null, 0);
	assert.deepEqual(combined.units.filter(u => u.goalId === early.id), alone.units);
	assert.equal(combined.missing, 45);
});
