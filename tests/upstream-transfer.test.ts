import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-w2-"));
const source = path.join(root, "source");
Object.assign(process.env, {
	LH_DATA_DIR: source, LH_AUTH_FILE: path.join(root, "auth.json"), LH_IGNORE_ENV_KEYS: "1",
});
const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { closeAllAppDbs } = await import("../src/store/sqlite/db.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
const { previewUpstreamTransfer, exportUpstreamTransfer } = await import("../src/server/upstream-transfer.ts");
const { importBackupArchiveV2Async } = await import("../src/server/backups-v2.ts");
const { storeAttachment, readAttachmentBytes } = await import("../src/server/attachments.ts");
const { newUserMessage } = await import("../src/core/native-messages.ts");
const { createSqliteGoalsStore } = await import("../src/store/sqlite/goals.ts");
const { createSqliteExamSimStore } = await import("../src/store/sqlite/exam-sim.ts");
const { createSqliteLearnerStore } = await import("../src/store/sqlite/learner.ts");
const { createSqliteChatStore } = await import("../src/store/sqlite/chats.ts");
const { createMockExamSimulation } = await import("../src/server/exam-sim.ts");
const { createGoal } = await import("../src/server/goals.ts");
const { stores } = await import("../src/server/stores.ts");
const { uploadToLibrary } = await import("../src/server/library.ts");
const { beginLongRunningProfileOperation, endLongRunningProfileOperation } = await import("../src/store/sqlite/profile-lock.ts");
after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});
const boot = bootstrapProfileStorage(source);
assert.ok(boot.ok);
const target = path.join(root, "bundle");
function contents() {
	return fs.readdirSync(source, { recursive: true, encoding: "utf8" }).sort().map(name => {
		const file = path.join(source, name);
		return [name, fs.statSync(file).isFile() ? fs.readFileSync(file) : null];
	});
}

async function seedLearningProfile() {
	const chat = stores.chatStore.createChat("Geometry");
	const attachment = storeAttachment({ bytes: Buffer.from("triangle"), filename: "notes.txt" });
	stores.chatStore.saveMessages(chat.id, [newUserMessage("Explain", [], [attachment.ref])]);
	const goal = createGoal({ kind: "exam", title: "Geometry", subject: "Math", topics: ["Angles"] });
	const exam = await createMockExamSimulation({ goalId: goal.id, templateOnly: true });
	const { entry } = stores.learnerStore.appendEvidence({
		id: "ev_w2", dedupeKey: "w2", at: new Date().toISOString(), sourceKind: "quiz",
		subject: "Math", topic: "Angles", competencyIds: [], promptSummary: "Right angle?",
		goalId: goal.id, chatId: chat.id, adjustments: [],
		original: { outcome: "solved", rung: "R0", missClass: null, score: 1, verdict: "ok", gradingMethod: "ai_assessment" },
	});
	await uploadToLibrary({ dataDir: source, files: [{ relativePath: "angles.md", bytes: Buffer.from("# Angles") }] });
	fs.writeFileSync(path.join(source, "settings.json"), JSON.stringify({ version: 2, future: { choice: 42 } }));
	fs.writeFileSync(path.join(source, "auth.json"), "private");
	fs.mkdirSync(path.join(source, "plugins/demo"), { recursive: true });
	fs.writeFileSync(path.join(source, "plugins/demo/main.js"), "private");
	fs.mkdirSync(path.join(source, "core-plugin-data/flashcards"), { recursive: true });
	fs.writeFileSync(path.join(source, "core-plugin-data/flashcards/credentials.json"), '{"token":"private"}');
	return { chat, goal, attachment, exam, entry };
}
const seeded = seedLearningProfile();

test("W2: original profile and independently restorable fork archive", async () => {
	const { chat, goal, attachment, exam, entry } = await seeded;
	const orphan = "core-plugin-data/session-notes/missing.md";
	fs.mkdirSync(path.dirname(path.join(source, orphan)), { recursive: true });
	fs.writeFileSync(path.join(source, orphan), "# No session");
	const before = contents();
	const preview = previewUpstreamTransfer(source);
	assert.deepEqual(preview.items.find(i => i.id === orphan),
		{ kind: "plugin", id: orphan, result: "archived", reason: "No matching chat" });
	assert.deepEqual(contents(), before);
	assert.ok(!fs.existsSync(target));
	for (const id of [goal.id, exam.id, entry.id, "future", attachment.ref.id, "library"]) {
		assert.ok(preview.items.some(i => i.id === id && i.result === "archived"));
	}
	assert.deepEqual(exportUpstreamTransfer(source, target, preview.revision), preview);
	assert.deepEqual(contents(), before);
	const profile = path.join(target, "profile");
	const record = JSON.parse(fs.readFileSync(path.join(profile, "chats", chat.id + ".json"), "utf8"));
	assert.equal(record.messages[0].content, "Explain");
	assert.equal(record.messages[0].attachments, undefined);
	const { backupId } = JSON.parse(fs.readFileSync(path.join(target, "transfer.json"), "utf8"));
	const restored = path.join(root, "restored");
	assert.ok(bootstrapProfileStorage(restored).ok);
	await importBackupArchiveV2Async({
		dataDir: restored, source: path.join(target, ".backups", backupId + ".tar.gz"), mode: "replace",
	});
	assert.ok(!fs.existsSync(path.join(profile, orphan)));
	assert.equal(fs.readFileSync(path.join(restored, orphan), "utf8"), "# No session");
	for (const dir of [profile, restored]) {
		assert.ok(!fs.existsSync(path.join(dir, "auth.json")));
		assert.ok(!fs.existsSync(path.join(dir, "plugins/demo/main.js")));
		assert.ok(!fs.existsSync(path.join(dir, "core-plugin-data/flashcards/credentials.json")));
	}
	assert.equal(createSqliteGoalsStore(restored).getGoal(goal.id)?.title, goal.title);
	assert.equal(createSqliteExamSimStore(restored).getSimulation(exam.id)?.goalId, goal.id);
	assert.deepEqual(createSqliteLearnerStore(restored).getEvidence(entry.id), entry);
	assert.deepEqual(createSqliteChatStore(restored).getChat(chat.id), stores.chatStore.getChat(chat.id));
	assert.equal(readAttachmentBytes(attachment.ref.id, restored)?.bytes.toString(), "triangle");
	assert.equal(fs.readFileSync(path.join(restored, "library/files/angles.md"), "utf8"), "# Angles");
	assert.equal(JSON.parse(fs.readFileSync(path.join(restored, "settings.json"), "utf8")).future.choice, 42);
});

test("W2: reject busy profiles, embedded credentials and broken graph references", () => {
	const data = path.join(root, "guarded");
	assert.ok(bootstrapProfileStorage(data).ok);
	const token = beginLongRunningProfileOperation(data, "busy");
	try {
		assert.throws(() => previewUpstreamTransfer(data), /long-running/);
	} finally {
		endLongRunningProfileOperation(token, data);
	}
	const settings = path.join(data, "settings.json");
	fs.writeFileSync(settings, '{"version":2,"unknown":{"accessToken":"private"}}');
	assert.throws(() => previewUpstreamTransfer(data), /Credentials/);
	fs.writeFileSync(settings, '{"version":2}');
	const chat = createSqliteChatStore(data).createChat("Graph");
	fs.mkdirSync(path.join(data, "graph"), { recursive: true });
	fs.writeFileSync(path.join(data, "graph/nodes.jsonl"), JSON.stringify({
		provenance: [{ chatId: chat.id, messageId: "gone" }],
	}));
	assert.throws(() => previewUpstreamTransfer(data), /Missing graph reference/);
});

test("W3: current original messages win, fork-only references and evidence survive a return", async () => {
	await seeded;
	const { switchProfile, isValidSessionNoteId } = await import("../src/server/profile-switch.ts");
	assert.equal(isValidSessionNoteId("chat_mxykfdd5_ff7740eb"), true);
	assert.equal(isValidSessionNoteId("a".repeat(250)), true);
	for (const badId of ["", "a".repeat(251), "con", "NUL", "com1", "lpt9", "bad.id"]) {
		assert.equal(isValidSessionNoteId(badId), false, badId);
	}
	fs.writeFileSync(path.join(source, "plugins-state.json"), JSON.stringify({ version: 1, enabled: { demo: true } }));
	const request = { direction: "out", name: "angles" };
	const preview = await switchProfile(request);
	assert.ok(preview.items.some(i => i.id === "demo" && i.kind === "Missing community plugin"));
	assert.ok(!fs.existsSync(preview.destination));
	const out = await switchProfile({ ...request, revision: preview.revision });
	await assert.rejects(switchProfile(request), /already exists/);
	const chats = path.join(out.destination, "chats");
	const file = path.join(chats, fs.readdirSync(chats)[0]!);
	const chat = JSON.parse(fs.readFileSync(file, "utf8"));
	const back = { direction: "back", name: "return", from: "angles" };
	const switches = path.join(out.destination, "plugins-state.json");
	assert.equal(JSON.parse(fs.readFileSync(switches, "utf8")).enabled.demo, undefined);
	fs.writeFileSync(switches, JSON.stringify({ version: 1, enabled: { foreign: true, "session-notes": true }, catalog: { disabled: {} } }));
	const notesDir = path.join(out.destination, "core-plugin-data", "session-notes");
	fs.mkdirSync(notesDir, { recursive: true });
	let boundaryNote = "# Geometry notes\n\n";
	// Split a four-byte character after bytes 1, 2 and 3 at successive read boundaries.
	for (const split of [1, 2, 3]) {
		const offset = split * 64 * 1024 - split;
		boundaryNote += "a".repeat(offset - Buffer.byteLength(boundaryNote)) + "😀";
	}
	boundaryNote += " 90°";
	fs.writeFileSync(path.join(notesDir, `${chat.id}.md`), boundaryNote);
	fs.writeFileSync(path.join(notesDir, `${chat.id}.json`), "{}");
	fs.writeFileSync(path.join(notesDir, "orphan.md"), "# Orphan note");
	const badUtf8Chat = { version: 2, id: "chat_bad_utf8", kind: "teach", title: "Bad UTF-8 note", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), messages: [] };
	fs.writeFileSync(path.join(chats, `${badUtf8Chat.id}.json`), JSON.stringify(badUtf8Chat));
	const invalidUtf8 = Buffer.from([0xff, 0xfe]);
	fs.writeFileSync(path.join(notesDir, `${badUtf8Chat.id}.md`), invalidUtf8);
	const initial = await switchProfile(back);
	for (const id of ["demo", "foreign", "disabled"]) assert.ok(initial.items.some(i => i.id === id && i.kind === "Missing community plugin"));
	chat.title = "Original edits";
	chat.messages.push(newUserMessage("Newer"));
	fs.writeFileSync(file, JSON.stringify(chat));
	fs.writeFileSync(path.join(out.destination, "settings.json"), JSON.stringify({
		version: 1, dictation: { language: "de", engine: "groq" }, customUnknown: 9,
	}));
	await assert.rejects(switchProfile({ ...back, revision: initial.revision }), /changed/);
	assert.ok(!fs.existsSync(initial.destination));
	const ready = await switchProfile(back);
	assert.match(ready.warnings.join(" "), /Groq/);
	assert.deepEqual(ready.items.find(item => item.id === `core-plugin-data/session-notes/${chat.id}.md`),
		{ kind: "Session Notes", id: `core-plugin-data/session-notes/${chat.id}.md`, result: "usable" });
	assert.deepEqual(ready.items.find(item => item.id === `core-plugin-data/session-notes/${chat.id}.json`),
		{ kind: "Session Notes", id: `core-plugin-data/session-notes/${chat.id}.json`, result: "archived", reason: "File preserved. Not a Markdown note." });
	assert.deepEqual(ready.items.find(item => item.id === "core-plugin-data/session-notes/orphan.md"),
		{ kind: "Session Notes", id: "core-plugin-data/session-notes/orphan.md", result: "archived", reason: "File preserved. No matching chat." });
	assert.deepEqual(ready.items.find(item => item.id === `core-plugin-data/session-notes/${badUtf8Chat.id}.md`),
		{ kind: "Session Notes", id: `core-plugin-data/session-notes/${badUtf8Chat.id}.md`, result: "archived", reason: "File preserved. Invalid UTF-8 encoding." });
	const done = await switchProfile({ ...back, revision: ready.revision });
	assert.ok(bootstrapProfileStorage(done.destination).ok);
	assert.deepEqual(JSON.parse(fs.readFileSync(path.join(done.destination, "plugins-state.json"), "utf8")).enabled, { "session-notes": true });
	assert.equal(fs.readFileSync(path.join(done.destination, "core-plugin-data", "session-notes", `${chat.id}.md`), "utf8"), boundaryNote);
	assert.equal(fs.readFileSync(path.join(done.destination, "core-plugin-data", "session-notes", "orphan.md"), "utf8"), "# Orphan note");
	assert.deepEqual(fs.readFileSync(path.join(done.destination, "core-plugin-data", "session-notes", `${badUtf8Chat.id}.md`)), invalidUtf8);
	const imported = createSqliteChatStore(done.destination).getChat(chat.id)!;
	assert.equal(imported.title, chat.title);
	assert.equal(imported.messages[1]?.content, "Newer");
	assert.equal(imported.messages[0]?.attachments?.[0]?.filename, "notes.txt");
	assert.equal(createSqliteLearnerStore(done.destination).getEvidence("ev_w2")?.chatId, chat.id);
	const settings = JSON.parse(fs.readFileSync(path.join(done.destination, "settings.json"), "utf8"));
	assert.equal(settings.future.choice, 42);
	assert.equal(settings.customUnknown, undefined);
	assert.equal(JSON.parse(fs.readFileSync(path.join(done.userData, "original-settings.json"), "utf8")).customUnknown, 9);
	assert.ok(ready.items.some(item => item.id === "customUnknown" && item.result === "archived"));
	assert.equal(settings.dictation.language, "de");
	assert.equal(stores.chatStore.getChat(chat.id)?.title, "Geometry");
	await assert.rejects(switchProfile({ ...back, name: "../escape" }), /name/i);
	// A later return must never silently resurrect a chat deleted in the original.
	fs.unlinkSync(file);
	fs.unlinkSync(switches);
	const next = { ...back, name: "after-delete" };
	const deleted = await switchProfile(next);
	assert.ok(deleted.items.some(item => item.id === chat.id && item.result === "archived"));
	assert.deepEqual(deleted.items.find(item => item.id === `core-plugin-data/session-notes/${chat.id}.md`),
		{ kind: "Session Notes", id: `core-plugin-data/session-notes/${chat.id}.md`, result: "archived", reason: "File preserved. No matching chat." });
	const returned = await switchProfile({ ...next, revision: deleted.revision });
	assert.ok(bootstrapProfileStorage(returned.destination).ok);
	assert.deepEqual(JSON.parse(fs.readFileSync(path.join(returned.destination, "plugins-state.json"), "utf8")).enabled, {});
	assert.equal(createSqliteChatStore(returned.destination).getChat(chat.id), null);
	assert.equal(createSqliteChatStore(done.destination).getChat(chat.id)?.title, "Original edits");
	const { backupId } = JSON.parse(fs.readFileSync(path.join(out.userData, "transfer.json"), "utf8"));
	fs.appendFileSync(path.join(out.userData, ".backups", backupId + ".tar.gz"), "changed");
	await assert.rejects(switchProfile({ ...back, name: "invalid" }), /archive is missing or changed/);
});

test("W3: a note read error aborts import without publishing a profile or leaving staging", async (t) => {
	const { switchProfile } = await import("../src/server/profile-switch.ts");
	const previous = process.env.LH_UPSTREAM_PROFILE;
	const fixture = path.resolve("tests/fixtures/upstream-v0.9.3");
	const note = path.join(fixture, "core-plugin-data/session-notes/chat_mxykfdd5_ff7740eb.md");
	process.env.LH_UPSTREAM_PROFILE = fixture;
	try {
		const first = { direction: "first", name: "read-error" };
		const preview = await switchProfile(first);
		const parent = path.dirname(preview.userData);
		const before = fs.readdirSync(parent);
		const failure = Object.assign(new Error("Cannot read session note"), { code: "EIO" });
		const copy = fs.copyFileSync;
		t.mock.method(fs, "copyFileSync", (...args: Parameters<typeof copy>) => {
			copy(...args);
			// Fail the validation read, after the initial source hash has succeeded.
			if (args[0] === note) t.mock.method(fs, "readSync", () => { throw failure; }, { times: 1 });
		});
		await assert.rejects(switchProfile({ ...first, revision: preview.revision }), error => error === failure);
		assert.ok(!fs.existsSync(preview.userData));
		assert.deepEqual(fs.readdirSync(parent), before);
	} finally {
		if (previous === undefined) delete process.env.LH_UPSTREAM_PROFILE;
		else process.env.LH_UPSTREAM_PROFILE = previous;
	}
});

test("W3: original-only import reads the configured profile and does not require an archive", async () => {
	const { switchProfile } = await import("../src/server/profile-switch.ts");
	const fixture = path.resolve("tests/fixtures/upstream-v0.9.3");
	const previous = process.env.LH_UPSTREAM_PROFILE;
	const first = { direction: "first", name: "standalone" };
	try {
		delete process.env.LH_UPSTREAM_PROFILE;
		await assert.rejects(switchProfile({ ...first, source: fixture }), /LH_UPSTREAM_PROFILE/);
		process.env.LH_UPSTREAM_PROFILE = fixture;
		const preview = await switchProfile(first);
		assert.deepEqual(preview.items.find(item => item.id === "core-plugin-data/session-notes/chat_mxykfdd5_ff7740eb.md"),
			{ kind: "Session Notes", id: "core-plugin-data/session-notes/chat_mxykfdd5_ff7740eb.md", result: "usable" });
		assert.match(preview.warnings.join(" "), /No fork archive/);
		const result = await switchProfile({ ...first, revision: preview.revision });
		assert.ok(bootstrapProfileStorage(result.destination).ok);
		assert.equal(createSqliteChatStore(result.destination).listChats().length, 2);
		await assert.rejects(switchProfile(first), /already exists/);
	} finally {
		if (previous === undefined) delete process.env.LH_UPSTREAM_PROFILE;
		else process.env.LH_UPSTREAM_PROFILE = previous;
	}
});

test("W2: concurrent source change prevents publication and removes staging", (t) => {
	const data = path.join(root, "concurrent");
	assert.ok(bootstrapProfileStorage(data).ok);
	const settings = path.join(data, "settings.json");
	fs.writeFileSync(settings, '{"version":2}');
	const dest = path.join(root, "discard");
	const { revision } = previewUpstreamTransfer(data);
	const before = fs.readdirSync(root);
	const write = fs.writeFileSync;
	t.mock.method(fs, "writeFileSync", (...args: Parameters<typeof write>) => {
		write(...args);
		if (path.basename(String(args[0])) === "transfer.json") write(settings, '{"version":2,"new":true}');
	});
	assert.throws(() => exportUpstreamTransfer(data, dest, revision), /changed during transfer/);
	assert.deepEqual(fs.readdirSync(root), before);
	assert.equal(JSON.parse(fs.readFileSync(settings, "utf8")).new, true);
});

test("W2: occupied target, cancellation, stale preview and missing attachment leave no new bundle", () => {
	const data = path.join(root, "negative");
	assert.ok(bootstrapProfileStorage(data).ok);
	const store = createSqliteChatStore(data);
	const chat = store.createChat("First");
	const dest = path.join(root, "incomplete");
	const { revision } = previewUpstreamTransfer(data);
	const existing = path.join(root, "existing");
	fs.mkdirSync(existing);
	fs.writeFileSync(path.join(existing, "keep"), "unchanged");
	assert.throws(() => exportUpstreamTransfer(data, existing, revision), /already exists/);
	assert.equal(fs.readFileSync(path.join(existing, "keep"), "utf8"), "unchanged");
	assert.throws(() => exportUpstreamTransfer(data, path.join(data, "inside"), revision), /outside/);
	assert.throws(() => exportUpstreamTransfer(data, dest, revision, AbortSignal.abort()), /abort/i);
	store.renameChat(chat.id, "Changed");
	assert.throws(() => exportUpstreamTransfer(data, dest, revision), /changed since preview/);
	const attachment = storeAttachment({ bytes: Buffer.from("missing"), filename: "lost.txt", dataDir: data });
	store.saveMessages(chat.id, [newUserMessage("lost", [], [attachment.ref])]);
	fs.unlinkSync(attachment.filePath);
	const before = fs.readdirSync(root);
	assert.throws(() => previewUpstreamTransfer(data), /attachment/i);
	assert.deepEqual(fs.readdirSync(root), before);
	assert.ok(!fs.existsSync(dest));
});
