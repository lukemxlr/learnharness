import { test } from "node:test";
import assert from "node:assert/strict";
import { defaultPractice } from "../src/core/practice-config.ts";
import { practiceBrief, practiceProgress } from "../src/core/practice-progress.ts";
import { buildPracticeReport } from "../src/core/practice-report.ts";
import { newProblemDismissedMarker, newThinkingMessage, type LhMessage } from "../src/core/native-messages.ts";
import type { EvidenceEntry } from "../src/core/contracts/learner.ts";

function call(id: string, name: string, args: object): LhMessage[] {
	return [
		{
			role: "assistant",
			id: "m" + id,
			timestamp: 100,
			stopReason: "toolUse",
			content: [{ type: "toolCall", id, name, arguments: args }],
		},
		{
			role: "toolResult",
			id: "r" + id,
			toolCallId: id,
			toolName: name,
			timestamp: 101,
			isError: false,
			content: [],
			details: null,
		},
	] as LhMessage[];
}
const pose = (id: string) => call(id, "problem", { statement: id, modelSolution: "secret" + id, mode: "recall" });
const end = (id: string, extra = {}) =>
	call("c" + id, "conclude", { problemCallId: id, outcome: "solved", verdict: "yes", rung: "R0", ...extra });
const report = (messages: LhMessage[], evidence: EvidenceEntry[] = []) =>
	buildPracticeReport(
		{
			id: "chat",
			createdAt: "",
			updatedAt: "",
			title: "Test",
			kind: "practice",
			messages,
		},
		evidence,
	);
function proof(id: string): EvidenceEntry {
	return {
		chatId: "chat",
		toolCallId: "c" + id,
		sourceKind: "practice",
		original: { outcome: "solved", rung: "R0", gradingMethod: "ai_assessment" },
		competencyIds: ["math"],
		adjustments: [],
	} as unknown as EvidenceEntry;
}
test("worksheet responses survive retries in pose order without revealing the open solution", () => {
	const a = newThinkingMessage("a", "first", [{ type: "image", mimeType: "image/png", data: "AAAA" }], [], {
		batchId: "batch",
	});
	const b = newThinkingMessage("b", "second", [{ type: "image", mimeType: "image/png", data: "BBBB" }], [], {
		batchId: "batch",
	});
	const r = report([...pose("a"), ...pose("b"), b, a, ...end("b"), { ...a, id: "retry" }], [proof("b")]);
	assert.deepEqual(
		r.items.map((i) => i.answers.length),
		[1, 1],
	);
	assert.deepEqual(
		r.items.map((i) => i.answers[0]?.images[0]?.data),
		["AAAA", "BBBB"],
	);
	assert.equal(r.items[1]?.solution, "secretb");
	assert.ok(!JSON.stringify(r).includes("secreta"));
	assert.equal(r.counts.independent, 1);
	assert.equal(r.items[0]?.activeMs, null);
});
test("only explicit correction of an earlier distinct answer earns corrected", () => {
	const a = newThinkingMessage("a", "1");
	const before = [...pose("a"), a, newThinkingMessage("a", "2")];
	for (const correctedFromMessageId of [undefined, "other", a.id]) {
		const r = report([...before, ...end("a", { correctedFromMessageId })], [proof("a")]);
		assert.equal(r.counts.corrected, correctedFromMessageId === a.id ? 1 : 0);
	}
});
test("ambiguous legacy conclusion never unlocks a sibling", () => {
	const finish = end("a", { problemCallId: undefined });
	assert.equal(report([...pose("a"), ...finish]).items[0]?.solution, "secreta");
	assert.ok(!JSON.stringify(report([...pose("a"), ...pose("b"), ...finish])).includes("secret"));
});

test("repeated causes prioritize latest failed submission, independent of worksheet order", () => {
	const missed = (id: string, missClass: string, at: number) =>
		end(id, { outcome: "movedOn", missClass }).map((m) => ({ ...m, timestamp: at }));
	const r = report([
		...pose("a"),
		...pose("b"),
		...pose("c"),
		...missed("b", "cue", 200),
		...missed("a", "cue", 300),
		...missed("c", "execution", 400),
	]);
	assert.deepEqual(r.difficulties, [{ missClass: "cue", count: 2 }]);
	assert.equal(r.priorityKey, r.items[0]?.key);
	assert.equal(r.counts.unsolved, 3);
});
test("interim help counts only on successful response and never becomes a submission", () => {
	const ask = {
		role: "custom",
		id: "ask",
		customType: "practice-action",
		timestamp: 120,
		content: "",
		details: { problemCallId: "a", type: "interim-check", intent: "hint", images: [] },
	} as LhMessage;
	for (const stopReason of ["error", "stop"]) {
		const reply = {
			role: "assistant",
			id: "reply",
			timestamp: 125,
			stopReason,
			content: [{ type: "text", text: "Look again" }],
		} as LhMessage;
		assert.equal(practiceProgress([...pose("a"), ...pose("b"), ask, reply]).interimPending, false);
		const r = report([...pose("a"), ask, reply, newThinkingMessage("a", "answer"), ...end("a")], [proof("a")]);
		assert.equal(r.items[0]?.answers.length, 1);
		assert.equal(r.items[0]?.help.length, stopReason === "stop" ? 1 : 0);
		assert.equal(r.counts.assisted, stopReason === "stop" ? 1 : 0);
	}
});
const askForCheck = (id: string) => ({
	role: "custom", id: "check-" + id, customType: "practice-action", timestamp: 120, content: "",
	details: { problemCallId: id, type: "interim-check", intent: "hint",
		images: [{ type: "image", mimeType: "image/png", data: "BBBB" }] },
} as LhMessage);
const replyText = (text: string) => ({
	role: "assistant", id: text, timestamp: 125, stopReason: "stop", content: [{ type: "text", text }],
} as LhMessage);

test("a check receives its own image and reply while another question remains in help mode", () => {
	const help = { ...askForCheck("a"), details: { type: "help", problemCallId: "a", value: "Hint" } } as LhMessage;
	const r = report([...pose("a"), ...pose("b"), help, replyText("Hint A"), askForCheck("b"), replyText("Check B")]);
	assert.deepEqual(r.items.map(i => i.help.map(h => h.text)), [["Hint A"], ["Check B"]]);
	assert.equal(r.items[1]?.help[0]?.images[0]?.data, "BBBB");
});

test("an exact solution supplied before revision disqualifies only the matching strength", () => {
	const r = report([...pose("a"), ...pose("b"), newThinkingMessage("a", "partial"),
		replyText("secreta"), newThinkingMessage("a", "secreta"), newThinkingMessage("b", "secretb"),
		...end("a"), ...end("b")], [proof("a"), { ...proof("b"), competencyIds: ["other"] }]);
	assert.deepEqual(r.items.map(i => i.group), ["assisted", "independent"]);
	assert.deepEqual(r.strengths, ["other"]);
});

test("unattributed worksheet feedback prevents stale R0 records becoming strengths", () => {
	const r = report([...pose("a"), ...pose("b"), newThinkingMessage("a", "partial"),
		newThinkingMessage("b", "draft"), replyText("Check the sign again."),
		newThinkingMessage("a", "revised"), ...end("a"), ...end("b")], [proof("a"), proof("b")]);
	assert.deepEqual(r.items.map(i => i.group), ["uncertain", "uncertain"]);
	assert.deepEqual(r.strengths, []);
});

test("one check keeps all tutor text across tool calls exactly once", () => {
	const [tool, receipt] = call("inspect", "inspect", {});
	assert.ok(tool?.role === "assistant" && receipt);
	tool.content.unshift({ type: "text", text: "First" }, { type: "text", text: "Second" });
	const r = report([...pose("b"), askForCheck("b"), tool, receipt, replyText("Explanation")]);
	assert.deepEqual(r.items[0]?.help.map(h => h.text), ["First\nSecond\nExplanation"]);
});

test("a stale conclusion or failed receipt cannot release an open solution", () => {
	for (const finish of [end("x"), end("a").map((m) => (m.role === "toolResult" ? { ...m, isError: true } : m))]) {
		const r = report([...pose("a"), ...finish]);
		assert.equal(r.counts.open, 1);
		assert.equal(r.items[0]?.solution, undefined);
	}
});

test("an implicit close after parking a sibling only unlocks the remaining task", () => {
	const r = report([
		...pose("a"),
		...pose("b"),
		newProblemDismissedMarker("b", "later"),
		newThinkingMessage("a", "11"),
		...end("a", { problemCallId: undefined }),
	]);
	assert.equal(r.items[0]?.solution, "secreta");
	assert.equal(r.items[1]?.status, "parked");
	assert.ok(!JSON.stringify(r).includes("secretb"));
});

test("replaced, dismissed and excluded tasks never count as achievements", () => {
	const excluded = proof("fresh");
	excluded.adjustments.push({ action: "exclude" } as EvidenceEntry["adjustments"][number]);
	const r = report(
		[
			...pose("old"),
			...call("fresh", "problem", { statement: "replacement", mode: "recall", replacesProblemCallId: "old" }),
			newThinkingMessage("fresh", "1"),
			...end("fresh"),
			...pose("discard"),
			newProblemDismissedMarker("discard", "unclear"),
		],
		[excluded],
	);
	assert.deepEqual(
		r.items.map((i) => i.group),
		["excluded"],
	);
	assert.equal(r.total, 0);
	assert.deepEqual(r.strengths, []);
	assert.equal(r.priorityKey, null);
	assert.equal(report([]).spanMs, null);
});

test("stale or identical answers cannot turn an assessment edit into a correction", () => {
	const first = newThinkingMessage("a", "42");
	const adjusted = proof("a");
	adjusted.adjustments.push({
		action: "override",
		newAssessment: adjusted.original,
	} as EvidenceEntry["adjustments"][number]);
	for (const answer of ["42", "43"]) {
		const r = report(
			[...pose("a"), first, newThinkingMessage("a", answer), ...end("a", { correctedFromMessageId: first.id })],
			[answer === "42" ? proof("a") : adjusted],
		);
		assert.equal(r.counts.corrected, 0);
	}
});

test("retrying a batch does not advertise an extra revision to the tutor", () => {
	const sent = newThinkingMessage("a", "11", [], [], { batchId: "same" });
	const history = [...pose("a"), sent, { ...sent, id: "retry" }];
	assert.ok(!practiceBrief(defaultPractice, history).includes("Submitted message IDs"));
	const next = newThinkingMessage("a", "12");
	assert.ok(practiceBrief(defaultPractice, [...history, next]).includes(JSON.stringify([sent.id, next.id])));
});

test("plugin submissions follow the committed UUID, not the newest task or the tool call ID", () => {
	const input = { statement: "Code", mode: "composition", modelSolution: "secret-code", payload: {} };
	const [owner, receipt] = call("code", "code_problem", input);
	const snapshot = {
		protocolVersion: 1,
		problemId: "uuid",
		pluginId: "fixture",
		typeId: "code",
		label: "Code",
		contractVersion: 1,
		input,
		problemSchema: { type: "object" },
		submissionSchema: { type: "string" },
		requiresProcessing: false,
		requiresSubmissionRefinement: false,
	};
	const submit = (problemId: string): LhMessage => ({
		role: "custom",
		id: "submission" + problemId,
		customType: "plugin-problem-submission",
		timestamp: 120,
		content: "",
		display: true,
		details: {
			kind: "plugin-problem-submission",
			problemId,
			pluginId: "fixture",
			typeId: "code",
			contractVersion: 1,
			submission: "x = 2",
			thinking: "trace",
			submittedAt: new Date(120).toISOString(),
		},
	});
	const r = report([
		owner!,
		{ ...receipt, details: { pluginProblem: snapshot } } as LhMessage,
		...pose("native"),
		submit("code"),
		submit("uuid"),
		...end("code"),
	]);
	assert.deepEqual(
		r.items.map((i) => i.answers.map((a) => a.text)),
		[["x = 2\ntrace"], []],
	);
	assert.equal(r.items[0]?.solution, "secret-code");
	assert.ok(!JSON.stringify(r).includes("problemSchema"));
});

test("unknown time and absent solutions stay unknown, ties choose the latest miss", () => {
	const noSolution = call("a", "problem", { statement: "a", mode: "recall" });
	const r = report([
		...noSolution,
		...pose("b"),
		...end("a", { outcome: "movedOn", missClass: "cue" }),
		...end("b", { outcome: "movedOn", missClass: "execution" }).map((m) => ({ ...m, timestamp: 200 })),
	]);
	assert.equal(r.items[0]?.solution, undefined);
	assert.equal(r.priorityKey, r.items[1]?.key);
	assert.equal(r.spanMs, 99);
	assert.equal(report(noSolution).spanMs, null);
});

test("a recommendation never directs the learner to an ambiguous skill", () => {
	const entry = proof("a");
	entry.competencyIds = ["skill1", "skill2"];
	const r = buildPracticeReport({
		id: "chat", createdAt: "", updatedAt: "", title: "Test", kind: "practice",
		messages: [...pose("a"), newThinkingMessage("a", "12"), ...end("a")],
	}, [entry], () => true);
	assert.equal(r.next, null);
});
