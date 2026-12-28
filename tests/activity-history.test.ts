import assert from "node:assert/strict";
import { test } from "node:test";
import { applyChatToActivityIndex, createEmptyActivityIndex, projectActivityInsights, rebuildActivityIndex } from "../src/core/activity/index-model.ts";
import type { ChatRecord } from "../src/core/contracts/chat.ts";
import { activeProblemOf, concludedByDismissalPair } from "../src/core/native-messages.ts";

const now = new Date(2027, 0, 1, 12);
const timestamp = now.getTime();
function session(messages: unknown[]): ChatRecord {
	return {
		id: "practice", title: "Test", kind: "practice", learningContext: { subject: "Math" },
		createdAt: now.toISOString(), updatedAt: now.toISOString(), messages: messages as ChatRecord["messages"],
	};
}

function pair(id: string, name = "conclude", isError = false) {
	return [
		{ id: "m" + id, role: "assistant", timestamp, stopReason: "toolUse", content: [{
			type: "toolCall", id, name, arguments: name === "problem" ? { statement: "1+1?" } : { outcome: "solved" },
		}] },
		{ id: "r" + id, role: "toolResult", timestamp, toolName: name, toolCallId: id, isError, content: [] },
	] as const;
}

function solved(messages: unknown[]) {
	const chat = session(messages);
	const index = applyChatToActivityIndex(createEmptyActivityIndex(), chat);
	assert.deepEqual(index.days, rebuildActivityIndex({ chats: [chat] }).days);
	return projectActivityInsights({ index, now, rangeDays: 7, competencies: [], evidence: [], subjectFilter: "Math" }).summary.practiceSolved;
}

test("only the confirmed retry solves the open problem", () => {
	const failed = [...pair("p", "problem"), ...pair("x", "conclude", true)];
	const retried = [...failed, ...pair("y")];
	assert.equal(activeProblemOf(session(failed).messages)?.toolCallId, "p");
	assert.equal(activeProblemOf(session(retried).messages), null);
	assert.deepEqual([solved(failed), solved(retried)], [0, 1]);
});

test("dangling, mispaired, dismissed, failed and replayed conclusions", () => {
	const [call, receipt] = pair("x");
	const pose = pair("p", "problem");
	for (const tail of [
		[call], [receipt, call], [call, { ...receipt, toolName: "read" }],
		[call, { ...receipt, toolCallId: "other" }], [call, ...pair("another", "read"), receipt],
		[{ ...call, stopReason: "aborted" }, receipt], [{ ...call, stopReason: "error" }, receipt],
		concludedByDismissalPair("p"),
	]) assert.equal(solved([...pose, ...tail]), 0);
	assert.equal(solved([...pose, call, receipt, call, receipt]), 1);
	assert.equal(solved([...pose, call, receipt, ...pair("q", "problem"), ...pair("y")]), 2);
});

test("old transcripts without call IDs retain their practice totals", () => {
	const legacy = { role: "assistant", timestamp, content: [{ type: "toolCall", name: "conclude", arguments: { outcome: "solved" } }] };
	assert.equal(solved([legacy, legacy]), 2);
});

function study(...times: Date[]) {
	const chat = session(times.map((time, i) => ({ id: String(i), role: "user", timestamp: time.getTime(), content: "Hi" })));
	const index = rebuildActivityIndex({ chats: [chat] });
	const incremental = applyChatToActivityIndex(createEmptyActivityIndex(), chat);
	assert.deepEqual(incremental.days, index.days);
	assert.deepEqual(incremental.hourMinutes, index.hourMinutes);
	return index;
}

test("a burst crossing midnight keeps its turns, hours and one reading allowance", () => {
	const index = study(new Date(2026, 11, 31, 23, 59), new Date(2027, 0, 1, 0, 9), new Date(2027, 0, 1, 0, 19));
	const insights = projectActivityInsights({ index, now, rangeDays: 7, competencies: [], evidence: [], subjectFilter: "Math" });
	assert.deepEqual(insights.heatmapDays.slice(-2).map(d => [d.focusedMinutes, d.turns]), [[1, 1], [21, 2]]);
	assert.deepEqual([insights.hourMinutes[23], insights.hourMinutes[0]], [1, 21]);
	assert.equal(insights.summary.totalMinutes, 22);
	assert.equal(insights.summary.activeDays, 2);
	assert.equal(insights.summary.sessionsTouched, 1);
});

test("split the allowance itself and round once per burst, including after idle gaps", () => {
	const index = study(new Date(2027, 0, 1, 9, 59), new Date(2027, 0, 1, 10, 59, 45), new Date(2027, 0, 1, 11, 1, 30));
	assert.deepEqual(index.hourMinutes.slice(9, 12), [1, 1, 4]);
	assert.equal(index.days["2027-01-01"]?.focusedMinutes, 6);
});

test("elapsed minutes skip missing hours and combine repeated hours during DST", () => {
	const transitions = [
		["2026-03-29T00:55Z", "2026-10-25T00:55Z"], // Madrid
		["2026-03-08T06:55Z", "2026-11-01T05:55Z"], // New York
	];
	for (const date of transitions.flat()) {
		const start = new Date(date);
		const end = new Date(start.getTime() + 10 * 60_000);
		const index = study(start, end);
		const expected = Array<number>(24).fill(0);
		expected[start.getHours()]! += 5;
		expected[end.getHours()]! += 7;
		assert.deepEqual(index.hourMinutes, expected);
		assert.equal(index.weekdayMinutes.reduce((a, b) => a + b), 12);
	}
});

test("mastery counts evidence through each local day end and keeps the current point", () => {
	for (const date of [new Date(2027, 0, 1), new Date(2026, 2, 30), new Date(2026, 9, 26)]) {
		const at = date.getTime();
		const competency = {
			id: "c", subject: "Math", topic: "Algebra", title: "Algebra", goalIds: [], aliases: [],
			roadmapNodeIds: [], createdAt: new Date(at - 7 * 86_400_000).toISOString(), updatedAt: date.toISOString(),
		};
		for (const delta of [-1, 0, 30 * 60_000]) {
			const result = projectActivityInsights({
				index: createEmptyActivityIndex(), now: new Date(at + 36 * 3_600_000), rangeDays: 7,
				competencies: [competency],
				evidence: [{
					id: "e", dedupeKey: "e", sourceKind: "practice", subject: "Math", topic: "Algebra",
					at: new Date(at + delta).toISOString(), competencyIds: ["c"], promptSummary: "x", adjustments: [],
					original: { rung: "R0", outcome: "solved", score: 1, missClass: null, verdict: "OK", gradingMethod: "ai_assessment" },
				}],
			});
			assert.deepEqual(result.masterySeries.slice(-3).map(p => p.provisionalCount), [delta < 0 ? 1 : 0, 1, 1]);
			assert.equal(result.masterySeries.at(-1)?.date, result.heatmapDays.at(-1)?.date);
			assert.equal(result.masterySeries.at(-1)?.provisionalCount, result.summary.provisionalNow);
		}
	}
});
