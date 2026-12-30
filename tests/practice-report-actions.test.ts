import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fauxAssistantMessage, fauxToolCall, type JsonObject, type JsonValue } from "@earendil-works/pi-ai";
import { defaultPractice } from "../src/core/practice-config.ts";
import { newProblemDismissedMarker, newThinkingMessage, type LhMessage } from "../src/core/native-messages.ts";

const root = mkdtempSync(join(tmpdir(), "lh-report-actions-"));
process.env.LH_DATA_DIR = join(root, "data");
process.env.LH_AUTH_FILE = join(root, "auth.json");
const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { closeAllAppDbs } = await import("../src/store/sqlite/db.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
assert.equal(bootstrapProfileStorage(process.env.LH_DATA_DIR).ok, true);
after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	rmSync(root, { recursive: true, force: true });
});

const { stores: { chatStore, learnerStore } } = await import("../src/server/stores.ts");
const { readPracticeReport } = await import("../src/server/practice-report.ts");
const { POST: practicePost } = await import("../app/api/chats/[id]/practice/route.ts");

function pose(id: string, input: JsonObject, name = "problem", details: JsonValue = null): LhMessage[] {
	return [
		{ ...fauxAssistantMessage([fauxToolCall(name, input, { id })], { stopReason: "toolUse" }), id: "pose-" + id },
		{
			id: "ack-" + id,
			role: "toolResult",
			toolCallId: id,
			toolName: name,
			timestamp: Date.now(),
			isError: false,
			content: [],
			details,
		},
	];
}

function conclude(problemCallId: string, extra: JsonObject = {}): LhMessage[] {
	const id = "conclude-" + problemCallId;
	return [
		{
			...fauxAssistantMessage(
				[fauxToolCall("conclude", { problemCallId, outcome: "solved", verdict: "ok", rung: "R0", ...extra }, { id })],
				{ stopReason: "toolUse" },
			),
			id: "end-" + problemCallId,
		},
		{
			id: "end-ack-" + problemCallId,
			role: "toolResult",
			toolCallId: id,
			toolName: "conclude",
			timestamp: Date.now(),
			isError: false,
			content: [],
			details: null,
		},
	];
}

async function resumeRequest(chatId: string, problemCallId: string, afterId: string | undefined) {
	return practicePost(
		new Request("http://localhost/", {
			method: "POST",
			body: JSON.stringify({ type: "resume", value: problemCallId, after: afterId }),
		}),
		{ params: Promise.resolve({ id: chatId }) },
	);
}

test("single mode with parked A and open B marks only B resumable and matches the practice route", async () => {
	const { id } = chatStore.createChat("Single parked + open", "practice", { subject: "Math" });
	chatStore.saveSettings(id, { practice: { ...defaultPractice, viewMode: "single" } });
	chatStore.saveMessages(id, [
		...pose("pa1", { statement: "First problem", mode: "recall", modelSolution: "1" }),
		newProblemDismissedMarker("pa1", "later"),
		...pose("pa2", { statement: "Second problem", mode: "recall", modelSolution: "2" }),
	]);
	const view = readPracticeReport(id);
	assert.equal(view.report.items[0]?.status, "parked");
	assert.equal(view.report.items[0]?.canResume, false);
	assert.equal(view.report.items[1]?.status, "open");
	assert.equal(view.report.items[1]?.canResume, true);
	assert.deepEqual(view.report.next, { action: "resume", key: view.report.items[1]!.key, minutes: 5 });

	const res = await resumeRequest(id, "pa1", view.lastMessageId);
	assert.equal(res.status, 400);
});

test("single mode with parked A and no open problems marks A resumable and route accepts it", async () => {
	const { id } = chatStore.createChat("Single parked only", "practice", { subject: "Math" });
	chatStore.saveSettings(id, { practice: { ...defaultPractice, viewMode: "single" } });
	chatStore.saveMessages(id, [
		...pose("pa1", { statement: "First problem", mode: "recall", modelSolution: "1" }),
		newProblemDismissedMarker("pa1", "later"),
		...pose("pa2", { statement: "Second problem", mode: "recall", modelSolution: "2" }),
		newThinkingMessage("pa2", "2"),
		...conclude("pa2"),
	]);
	const view = readPracticeReport(id);
	assert.equal(view.report.items[0]?.status, "parked");
	assert.equal(view.report.items[0]?.canResume, true);
	assert.equal(view.report.items[1]?.canResume, false);
	assert.deepEqual(view.report.next, { action: "resume", key: view.report.items[0]!.key, minutes: 5 });

	const res = await resumeRequest(id, "pa1", view.lastMessageId);
	assert.equal(res.status, 200);
});

test("worksheet mode allows resuming parked native problem beside open native, but blocks parked plugin beside open native", async () => {
	const nativeChat = chatStore.createChat("Worksheet native", "practice", { subject: "Math" });
	chatStore.saveSettings(nativeChat.id, { practice: { ...defaultPractice, viewMode: "worksheet" } });
	chatStore.saveMessages(nativeChat.id, [
		...pose("wn1", { statement: "First", mode: "recall", modelSolution: "1" }),
		newProblemDismissedMarker("wn1", "later"),
		...pose("wn2", { statement: "Second", mode: "recall", modelSolution: "2" }),
	]);
	const nativeView = readPracticeReport(nativeChat.id);
	assert.equal(nativeView.report.items[0]?.canResume, true);
	assert.equal(nativeView.report.items[1]?.canResume, true);
	assert.equal((await resumeRequest(nativeChat.id, "wn1", nativeView.lastMessageId)).status, 200);

	const pluginInput = { statement: "Code", mode: "composition", modelSolution: "x", payload: { starter: "" } };
	const pluginSnapshot = {
		protocolVersion: 1,
		problemId: "p-uuid-1",
		pluginId: "example",
		typeId: "code",
		label: "Code",
		contractVersion: 1,
		input: pluginInput,
		problemSchema: { type: "object" },
		submissionSchema: { type: "string" },
		requiresProcessing: false,
		requiresSubmissionRefinement: false,
	};
	const pluginChat = chatStore.createChat("Worksheet plugin", "practice", { subject: "Math" });
	chatStore.saveSettings(pluginChat.id, { practice: { ...defaultPractice, viewMode: "worksheet" } });
	chatStore.saveMessages(pluginChat.id, [
		...pose("wp1", pluginInput, "code_problem", { pluginProblem: pluginSnapshot }),
		newProblemDismissedMarker("wp1", "later"),
		...pose("wp2", { statement: "Native", mode: "recall", modelSolution: "2" }),
	]);
	const pluginView = readPracticeReport(pluginChat.id);
	assert.equal(pluginView.report.items[0]?.canResume, false);
	assert.equal(pluginView.report.items[1]?.canResume, true);
	assert.deepEqual(pluginView.report.next, { action: "resume", key: pluginView.report.items[1]!.key, minutes: 5 });
	assert.equal((await resumeRequest(pluginChat.id, "wp1", pluginView.lastMessageId)).status, 400);
});

test("historical problems without modelSolution or with unusable choices set canRetry=false and do not recommend retry", () => {
	const missingSolution = chatStore.createChat("Missing solution", "practice", { subject: "Math" });
	chatStore.saveMessages(missingSolution.id, [
		...pose("ms1", { statement: "Old problem", mode: "recall" }),
		...conclude("ms1", { outcome: "movedOn", missClass: "cue" }),
	]);
	const msReport = readPracticeReport(missingSolution.id).report;
	assert.equal(msReport.items[0]?.canRetry, false);
	assert.equal(msReport.items[0]?.canPractice, false);
	assert.equal(msReport.priorityKey, msReport.items[0]?.key);
	assert.equal(msReport.next, null);

	const now = new Date().toISOString();
	learnerStore.upsertCompetency({
		id: "hist-skill",
		subject: "Math",
		topic: "Algebra",
		title: "Linear equations",
		aliases: [],
		goalIds: [],
		roadmapNodeIds: [],
		createdAt: now,
		updatedAt: now,
	});
	const badChoices = chatStore.createChat("Bad choices", "practice", { subject: "Math" });
	chatStore.saveMessages(badChoices.id, [
		...pose("bc1", {
			statement: "Pick",
			mode: "discrimination",
			format: "Single choice",
			choices: ["4", " 4 "],
			modelSolution: "4",
		}),
		...conclude("bc1", { outcome: "movedOn", missClass: "execution" }),
	]);
	learnerStore.appendEvidence({
		id: "ev-bc1",
		dedupeKey: "ev-bc1",
		subject: "Math",
		topic: "Algebra",
		at: now,
		sourceKind: "practice",
		chatId: badChoices.id,
		toolCallId: "conclude-bc1",
		competencyIds: ["hist-skill"],
		promptSummary: "Pick",
		adjustments: [],
		original: { outcome: "moved_on", rung: "R0", missClass: "execution", verdict: "ok", gradingMethod: "ai_assessment" },
	});
	const bcReport = readPracticeReport(badChoices.id).report;
	assert.equal(bcReport.items[0]?.canRetry, false);
	assert.equal(bcReport.items[0]?.canPractice, true);
	assert.deepEqual(bcReport.next, { action: "practice", key: bcReport.items[0]!.key, minutes: 10 });
});
