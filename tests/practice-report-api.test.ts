import assert from "node:assert/strict";
import fs, { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const root = mkdtempSync(join(tmpdir(), "lh-report-"));
process.env.LH_DATA_DIR = join(root, "active");
process.env.LH_AUTH_FILE = join(root, "auth.json");
const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { closeAllAppDbs, getAppDb } = await import("../src/store/sqlite/db.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	rmSync(root, { recursive: true, force: true });
});
const other = join(root, "other");
for (const dir of [process.env.LH_DATA_DIR, other]) assert.equal(bootstrapProfileStorage(dir).ok, true);
const { createSqliteChatStore } = await import("../src/store/sqlite/chats.ts");
const { stores } = await import("../src/server/stores.ts");
const { chatStore } = stores;
const { GET, PATCH } = await import("../app/api/chats/[id]/practice/report/route.ts");

async function request(id: string, query = "", patch?: unknown, status = 200) {
	const url = `http://localhost/api/chats/${id}/practice/report${query}`;
	const ctx = { params: Promise.resolve({ id }) };
	const response = patch === undefined ? await GET(new Request(url), ctx)
		: await PATCH(new Request(url, { method: "PATCH", body: JSON.stringify(patch) }), ctx);
	assert.equal(response.status, status);
	assert.equal(response.headers.get("Cache-Control"), "no-store");
	return response.json();
}

test("only earlier accessible practices with matching nonempty subject and topic can be compared", async () => {
	const context = { subject: "Mathe", topic: "Brüche" };
	function session(day: number, learning = context, teach = false) {
		const { id } = chatStore.createChat("Practice", teach ? undefined : "practice", learning);
		getAppDb().prepare("UPDATE chats SET created_at = ? WHERE id = ?").run(`2026-01-0${day}T00:00:00.000Z`, id);
		return id;
	}
	const oldest = session(1);
	const earlier = session(2, { subject: " mathe ", topic: " BRÜCHE " });
	const current = session(3);
	const foreign = createSqliteChatStore(other).createChat("Foreign", "practice", context).id;
	const teach = session(1, context, true);
	const missing = session(1, { ...context, topic: " " });
	const invalid = [current, foreign, teach, missing, session(4), session(3), session(1, { ...context, topic: "Algebra" }),
		session(1, { ...context, subject: "" }), session(1, { ...context, subject: "Science" })];
	const view = await request(current);
	assert.equal(view.report.chatId, current);
	assert.ok(!("choices" in view) && !("comparison" in view));
	const { choices } = await request(current, "?choices=1");
	assert.deepEqual(choices.map((choice: { chatId: string }) => choice.chatId), [earlier, oldest]);
	assert.deepEqual(Object.keys(choices[0]).sort(), ["chatId", "createdAt", "difficulty", "title"]);
	for (const id of invalid) await request(current, "?compareId=" + id, undefined, 404);
	for (const id of [foreign, teach]) await request(id, "", undefined, 404);
	assert.deepEqual(await request(missing, "?choices=1"), { choices: [] });
	const { revision } = await request(earlier);
	await request(earlier, "", { revision, note: "private" });
	await request(earlier, "", { revision, note: "overwrite" }, 409);
	const selected = await request(current, "?compareId=" + earlier);
	assert.equal(selected.comparison.chatId, earlier);
	assert.deepEqual(Object.keys(selected.comparison).sort(),
		["chatId", "counts", "createdAt", "difficulty", "spanMs", "subject", "title", "topic", "total"]);
	assert.doesNotMatch(JSON.stringify(selected), /private/);
	await request(current, "", { revision: selected.revision, note: "wrong comparison" }, 409);
	await request(current, "", { revision: selected.revision, compareId: foreign, note: "invalid" }, 404);
	const saved = await request(current, "", { revision: selected.revision, compareId: earlier, note: "compare" });
	assert.deepEqual(saved.comparison, selected.comparison);
	assert.equal(saved.review.note, "compare");
	chatStore.deleteChat(earlier);
	await request(current, "?compareId=" + earlier, undefined, 404);
});

const { newThinkingMessage, asAgentMessages, toLlmMessages } = await import("../src/core/native-messages.ts");
const { sessionMarkdown } = await import("../src/core/session-markdown.ts");

function call(id: string, name: string, args: object) {
	return [
		{ role: "assistant", id: "m" + id, timestamp: 100, stopReason: "toolUse",
			content: [{ type: "toolCall", id, name, arguments: args }] },
		{ role: "toolResult", id: "r" + id, toolCallId: id, toolName: name, timestamp: 101,
			isError: false, content: [], details: null },
	] as import("../src/core/native-messages.ts").LhMessage[];
}

const pose = () => call("p", "problem", { statement: "1+1?", mode: "recall", modelSolution: "hidden answer" });

test("private notes and marks survive reopening, stay out of chat outputs and disappear with the chat", async () => {
	const { id } = chatStore.createChat("Review", "practice");
	chatStore.saveMessages(id, [...pose(), newThinkingMessage("p", "2")]);
	const initial = await request(id);
	assert.equal(initial.lastMessageId, chatStore.getChat(id)!.messages.at(-1)!.id);
	assert.doesNotMatch(JSON.stringify(initial), /hidden answer/);
	const key = initial.report.items[0].key;
	const { revision } = initial;
	for (const patch of [null, {}, { revision }, { revision, note: 42 }, { revision, markedKeys: ["unknown"] },
		{ revision, markedKeys: "p" }, { revision, note: "x", extra: true }]) await request(id, "", patch, 400);
	const saved = await request(id, "", { revision, note: "personal memo", markedKeys: [key] });
	closeAllAppDbs();
	assert.deepEqual((await request(id)).review, { note: "personal memo", markedKeys: [key] });
	const chat = chatStore.getChat(id)!;
	assert.doesNotMatch(JSON.stringify([chat, chatStore.listChats(), toLlmMessages(asAgentMessages(chat.messages)),
		sessionMarkdown(chat.messages)]), /personal memo/);
	const edited = await request(id, "", { revision: saved.revision, note: "edited" });
	assert.deepEqual(edited.review, { note: "edited", markedKeys: [key] });
	const unmarked = await request(id, "", { revision: edited.revision, markedKeys: [] });
	assert.deepEqual(unmarked.review, { note: "edited", markedKeys: [] });
	const cleared = await request(id, "", { revision: unmarked.revision, note: "" });
	assert.deepEqual(cleared.review, { note: "", markedKeys: [] });
	await request(id, "", { revision: cleared.revision, note: "remove me" });
	chatStore.deleteChat(id);
	assert.equal(getAppDb().prepare("SELECT 1 FROM kv_state WHERE key = ?").get("practice_review:" + id), undefined);
});

test("strengths use known titles and an evidence adjustment invalidates the unchanged transcript", async () => {
	const { id, createdAt } = chatStore.createChat("Grading", "practice");
	chatStore.saveMessages(id, [...pose(), newThinkingMessage("p", "2"),
		...call("c", "conclude", { problemCallId: "p", outcome: "solved", verdict: "yes", rung: "R0" })]);
	const context = { subject: "Math", topic: "Arithmetic" };
	stores.learnerStore.upsertCompetency({ ...context, id: "addition", title: "Adding numbers",
		aliases: [], goalIds: [], roadmapNodeIds: [], createdAt, updatedAt: createdAt });
	stores.learnerStore.appendEvidence({
		...context, id: "proof", dedupeKey: "proof", at: createdAt, sourceKind: "practice", chatId: id, toolCallId: "c",
		competencyIds: ["addition", "unknown"], promptSummary: "1+1?", adjustments: [],
		original: { outcome: "solved", rung: "R0", missClass: null, verdict: "yes", gradingMethod: "ai_assessment" },
	});
	const before = await request(id);
	assert.deepEqual(before.report.items[0].competencyIds, ["addition", "unknown"]);
	assert.deepEqual(before.report.strengths, ["Adding numbers"]);
	stores.learnerStore.appendEvidenceAdjustment("proof", {
		id: "adjust", at: createdAt, action: "exclude", reasonCategory: "other", actor: "learner", isManualOverride: false,
	});
	const after = await request(id);
	assert.equal(after.report.counts.excluded, 1);
	assert.notEqual(after.revision, before.revision);
	await request(id, "", { revision: before.revision, note: "stale" }, 409);
});

test("the revision covers saved image bytes and missing attachments are identified", async t => {
	const { storeAttachment } = await import("../src/server/attachments.ts");
	const file = storeAttachment({ bytes: Buffer.from("abc"), filename: "work.txt", mimeType: "text/plain" });
	const { id } = chatStore.createChat("Images", "practice");
	const answer = newThinkingMessage("p", "2", [{ type: "image", mimeType: "image/png", data: "AAAA" }], [file.ref]);
	chatStore.saveMessages(id, [...pose(), answer]);
	const first = await request(id);
	assert.equal(first.report.items[0].answers[0].attachments[0].id, file.ref.id);
	const changed = newThinkingMessage("p", "2", [{ type: "image", mimeType: "image/png", data: "BBBB" }], [file.ref]);
	chatStore.saveMessages(id, [...pose(), { ...changed, id: answer.id, timestamp: answer.timestamp }]);
	const second = await request(id);
	assert.notEqual(second.revision, first.revision);
	writeFileSync(file.filePath, "xyz");
	const third = await request(id);
	assert.notEqual(third.revision, second.revision);
	const read = t.mock.method(fs, "readFileSync", new Proxy(fs.readFileSync, {
		apply(target, receiver, args) {
			if (args[0] === file.filePath) throw Object.assign(new Error("File disappeared"), { code: "ENOENT" });
			return Reflect.apply(target, receiver, args);
		},
	}));
	const unavailable = await request(id);
	read.mock.restore();
	assert.deepEqual(unavailable.report.items[0].answers[0].missingAttachmentIds, [file.ref.id]);
	rmSync(file.filePath);
	const missing = await request(id);
	assert.equal(missing.revision, unavailable.revision);
	assert.notEqual(missing.revision, third.revision);
	await request(id, "", { revision: third.revision, note: "stale" }, 409);
	assert.deepEqual(missing.report.items[0].answers[0].missingAttachmentIds, [file.ref.id]);
});
