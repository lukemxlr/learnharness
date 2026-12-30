import assert from "node:assert/strict";
import { fauxAssistantMessage, fauxToolCall, type JsonObject } from "@earendil-works/pi-ai";
import { test, after } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const dir = mkdtempSync(join(tmpdir(), "c03-"));
process.env.LH_DATA_DIR = join(dir, "profile");
process.env.LH_AUTH_FILE = join(dir, "auth.json");
const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
assert.ok(bootstrapProfileStorage(process.env.LH_DATA_DIR).ok);
const { closeAllAppDbs } = await import("../src/store/sqlite/db.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	rmSync(dir, { recursive: true, force: true });
});
const server = await import("../src/server/index.ts");
const { stores } = await import("../src/server/stores.ts");
const { applyCuratorDiff } = await import("../src/server/learner-memory.ts");
const chat = stores.chatStore.createChat("Practice", "practice", { subject: "Math" });
const current = () => stores.chatStore.getChat(chat.id)!;
const brief = () => server.buildTutorMemoryBriefForChat(current()) ?? "";
test("C03: two observations cannot change preferences, rejections and confirmations survive the curator", () => {
	const suggest = (statement: string) =>
		applyCuratorDiff({
			summary: "study",
			watchpointUpserts: [],
			watchpointResolutions: [],
			observationUpserts: [
				{
					kind: "effective_scaffold",
					scope: "general",
					statement,
					competencyIds: [],
					evidenceIds: ["a", "b"],
					falsificationCondition: "Check on the next attempt",
				},
			],
		});
	suggest("Use small steps");
	const first = stores.learnerStore.listObservations()[0]!;
	assert.equal(first.status, "unconfirmed");
	assert.doesNotMatch(brief(), /small steps/);
	server.changeTutorContext({ action: "reject", id: first.id });
	suggest("Use small steps");
	assert.equal(server.profileOverview().proposals.length, 0);
	suggest("Use diagrams");
	const proposal = server.profileOverview().proposals[0]!;
	const until = new Date(Date.now() + 86400000).toISOString();
	server.changeTutorContext({
		action: "accept",
		id: proposal.id,
		value: "Use labelled diagrams",
		target: "preference",
		subjectId: "",
		until,
	});
	assert.equal(server.getPersonalProfile().preferences.freeformNotes, "Use labelled diagrams");
	assert.doesNotMatch(brief(), /labelled diagrams/);
	const history = server.profileOverview().history[0]!;
	server.changeTutorContext({ action: "restore", id: history.id });
	assert.equal(server.getPersonalProfile().preferences.freeformNotes, undefined);
	assert.equal(server.profileOverview().rules.expiry["preferences.freeformNotes"], undefined);
	server.changeTutorContext({ action: "restore", id: server.profileOverview().history[0]!.id });
	assert.equal(server.profileOverview().rules.expiry["preferences.freeformNotes"], until);
	suggest("Read the axes");
	const note = server.profileOverview().proposals[0]!;
	server.changeTutorContext({ action: "accept", id: note.id, target: "note", value: "Read both axes" });
	suggest("Read both axes");
	assert.match(brief(), /Read both axes/);
	server.changeTutorContext({ action: "manualOnly", enabled: true });
	suggest("Check scale");
	assert.equal(server.profileOverview().proposals.length, 0);
	assert.equal(server.profileOverview().decisions.length, 3);
	assert.match(brief(), /Read both axes/);
	server.changeTutorContext({ action: "exclude", key: "history", excluded: true });
	assert.doesNotMatch(brief(), /Read both axes/);
});
test("C03: preview is not a receipt, exclusions survive reload, past receipts are immutable", () => {
	server.savePersonalProfile({
		...server.getPersonalProfile(),
		preferences: { freeformNotes: "Short examples", teachingLanguage: "de" },
		subjects: [
			{ id: "s1", name: "Math", instructions: "Use shapes", targetGrade: "A" },
			{ id: "s2", name: "Music", instructions: "Private music" },
		],
	});
	server.changeTutorContext({ action: "share", enabled: true });
	assert.equal(server.profileOverview().rules.expiry["preferences.freeformNotes"], undefined);
	assert.match(brief(), /Short examples/);
	assert.match(brief(), /Use shapes/);
	assert.doesNotMatch(brief(), /Private music/);
	assert.equal(server.sessionTutorContext(chat.id).requests.length, 0);
	const sent = server.prepareTutorContext(current());
	server.recordTutorRequest(chat.id, sent.fields);
	function tool(name: string, id: string, input: JsonObject) {
		return [
			{ ...fauxAssistantMessage([fauxToolCall(name, input, { id })], { stopReason: "toolUse" }), id: "pose-" + id },
			{
				id: "ack-" + id,
				role: "toolResult" as const,
				toolCallId: id,
				toolName: name,
				timestamp: Date.now(),
				isError: false,
				content: [],
				details: null,
			},
		];
	}
	const open = tool("problem", "p1", { statement: "Solve", mode: "recall", modelSolution: "1" });
	stores.chatStore.saveMessages(chat.id, open);
	assert.doesNotMatch(JSON.stringify(server.sessionTutorContext(chat.id)), /Short examples|Use shapes/);
	stores.chatStore.saveMessages(chat.id, [
		...open,
		...tool("conclude", "c1", {
			problemCallId: "p1",
			outcome: "solved",
			verdict: "ok",
			rung: "R0",
		}),
	]);
	assert.match(JSON.stringify(server.sessionTutorContext(chat.id).requests), /Short examples/);
	server.changeTutorContext({ action: "exclude", chatId: chat.id, key: "preferences.freeformNotes", excluded: true });
	server.changeTutorContext({ action: "exclude", key: "subjects", excluded: true });
	assert.doesNotMatch(brief(), /Short examples|Use shapes/);
	assert.match(JSON.stringify(server.sessionTutorContext(chat.id).requests), /Short examples/);
	assert.throws(() => server.changeTutorContext({ action: "exclude", key: "garbage", excluded: true }));
	server.clearPersonalProfile("all");
	assert.equal(server.profileOverview().history.length, 0);
	assert.equal(server.profileOverview().decisions.length, 0);
	assert.deepEqual(server.profileOverview().rules.excluded, ["history"]);
	assert.doesNotMatch(brief(), /Read both axes/);
	assert.doesNotMatch(brief(), /Short examples/);
});
