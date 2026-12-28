// Run from the checkout being tested. Resolve each application import there,
// including the original's own JSON reader, never via the other app's stores.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const [op, result] = process.argv.slice(2);
const data = process.env.LH_DATA_DIR;
const root = path.dirname(result);
assert.ok(data && path.basename(root).startsWith("lh-w1-"));
assert.ok(path.dirname(data) === root || /^\.lh-transfers-[a-f0-9]+[\\/](original-out|fork-in)[\\/]data$/.test(path.relative(root, data)));
const load = (file) => import(pathToFileURL(path.resolve(file)).href);
const original = ["original", "stale", "change-original", "check-original", "empty", "exported", "continue", "reopen-notes"].includes(op);
const teach = "chat_mxykfdd5_ff7740eb";
const practice = "chat_mxykfddl_9e7655ac";
const updated = op === "reopen-notes" || op === "returned-card" || op === "returned-reopen";
const forkEdited = op === "returned-reopen";
const practiceText = "## Practice\n\n| A | B |\n|---|---|\n| 1 | 2 |";
const teachEdit = "## A3 note\n\n```js\nconst angle = 90;\n```";
const practiceEdit = practiceText + "\n\n**90\u00b0**";
const teachForkEdit = teachEdit + "\n\nEdited in fork";
const practiceForkEdit = practiceEdit + "\n\nEdited in fork";
const first = "msg_mxykfddx_d82e9303";
const png = "6b1048f8a6d40bac0b2954c18fefa40c4ea7a96120fc2e54b7317c0e43c2bbec";
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

fs.mkdirSync(data, { recursive: true });
assert.equal((await load("config.ts")).PATHS.data, data);
const boot = original ? null : (await load("src/server/profile-bootstrap.ts")).bootstrapProfileStorage(data);
if (boot) assert.ok(boot.ok, boot.error);
let host;
try {
	const store = original ? (await load("src/store/chats.ts")).chatStore
		: (await load("src/store/sqlite/chats.ts")).createSqliteChatStore(data);
	const { newUserMessage } = await load("src/core/native-messages.ts");
	if (op === "fresh") store.createChat("SQLite only");
	if (op !== "fresh" && op !== "empty") {
		const a = store.getChat(teach);
		const b = store.getChat(practice);
		assert.equal(b.kind, "practice");
		assert.equal(b.title, "Practice A3");
		assert.deepEqual(b.messages.map(m => [m.id, m.content]), [["msg_mxykfdeh_24dc1aac", "Exercise A3"]]);
		assert.equal(a.messages[0].id, first);
		const [text, image] = a.messages[0].content;
		assert.equal(text.text, "A3: right angle");
		assert.equal(sha(Buffer.from(image.data, "base64")), png);
		assert.equal(a.imageSnapshots[png].data, image.data);
		const { graphStore } = await load("src/store/graph.ts");
		assert.deepEqual(graphStore.readNodes().map(n => [n.id, n.provenance]),
			[["n_a3", [{ chatId: teach, messageId: first }]]]);
		const noteFile = id => fs.readFileSync(path.join(data, "core-plugin-data/session-notes", id + ".md"));
		if (forkEdited) {
			assert.deepEqual(noteFile(teach), Buffer.from(teachForkEdit));
			assert.deepEqual(noteFile(practice), Buffer.from(practiceForkEdit));
		} else if (updated) {
			assert.deepEqual(noteFile(teach), Buffer.from(teachEdit));
			assert.deepEqual(noteFile(practice), Buffer.from(practiceEdit));
		} else {
			const note = noteFile(teach);
			assert.equal(sha(note), "52af02f3bb6f1a9d3ab75ffe4bb82a11cc12ebcc749d5d39b5aafe94f6100ccb");
			if (op.endsWith("-card") || op === "export" || op === "return") {
				assert.deepEqual(noteFile(practice), Buffer.from(practiceText));
			}
		}
		const settings = (await load("src/store/settings.ts")).readSettings();
		assert.equal(settings.dictation.language, "de");
		assert.equal(settings.dictation.engine, op === "original" ? "groq" : undefined);

		if (updated) {
			assert.equal(a.title, "Updated in original");
			assert.equal(a.messages[2].content, "Third turn W3");
			assert.ok(store.listChats().some(c => c.title === "New in original"));
		} else if (op.startsWith("restart") || ["exported", "export", "continue", "return"].includes(op)) {
			assert.equal(a.title, "Fork W1");
			assert.equal(a.messages.length, 2);
			assert.equal(a.messages[1].content, "Second turn W1");
			assert.ok(store.listChats().some(c => c.title === "Fork only"));
		} else if (op === "check-original") {
			assert.equal(a.title, "Original W1");
			assert.ok(store.listChats().some(c => c.title === "Original only"));
		} else {
			assert.equal(store.listChats().length, 2);
			assert.equal(a.title, "Triangle A3");
			assert.equal(a.messages.length, 1);
		}
		if (op === "continue") {
			store.renameChat(teach, "Updated in original");
			store.saveMessages(teach, [...a.messages, newUserMessage("Third turn W3")]);
			store.createChat("New in original");
		}
		if (op.startsWith("import")) {
			store.renameChat(teach, "Fork W1");
			store.saveMessages(teach, [...a.messages, newUserMessage("Second turn W1")]);
			store.createChat("Fork only");
		}
		if (op === "change-original") {
			store.renameChat(teach, "Original W1");
			store.createChat("Original only");
		}
		if (original || op.endsWith("-card") || op === "returned-reopen") {
			host = await (await load("src/server/plugins.ts")).getPluginHost();
			if (original || op === "returned-card" || op === "returned-reopen") {
				const read = sessionId => host.call("session-notes", "read-note", { sessionId });
				const save = (sessionId, text, expected) => host.call("session-notes", "save-note", { sessionId, text, expected });
				const saved = await read(teach);
				assert.equal(saved.text, forkEdited ? teachForkEdit : updated ? teachEdit : "## A3 note");
				if (op === "original") {
					assert.equal((await read(practice)).revision, null);
					assert.equal((await save(practice, practiceText, null)).status, "saved");
				}
				const exercise = await read(practice);
				assert.equal(exercise.text, forkEdited ? practiceForkEdit : updated ? practiceEdit : practiceText);
				if (op === "continue" || op === "returned-card") {
					const nextTeach = op === "continue" ? teachEdit : teachForkEdit;
					const nextPractice = op === "continue" ? practiceEdit : practiceForkEdit;
					const writes = await Promise.all([
						save(teach, nextTeach, saved.revision),
						save(practice, nextPractice, exercise.revision),
					]);
					assert.deepEqual(writes.map(w => w.status), ["saved", "saved"]);
					assert.equal((await save(teach, "stale", saved.revision)).status, "conflict");
					assert.equal((await read(teach)).text, nextTeach);
					assert.equal((await read(practice)).text, nextPractice);
				}
			}
			const readCard = async () => {
				const state = await host.call("flashcards", "get-state", {});
				assert.equal(state.propositions.length, 1);
				const card = state.propositions[0];
				assert.equal(card.id, "manual:851ab2e4-525a-4849-bce2-85caf71a41b4");
				assert.equal(card.cues[0].id, "9c4956af-8771-4bdb-8507-ee9c842689b9");
				assert.equal(card.cues[0].question, "Right angle?");
				return card;
			};
			if (op === "import-card") {
				const card = await readCard();
				assert.equal(card.cues[0].answer, "90 deg");
				await host.call("flashcards", "save-cue", {
					propositionId: card.id, cueId: card.cues[0].id, version: card.version,
					question: card.cues[0].question, answer: "90 degrees (W1)",
				});
			}
			assert.equal((await readCard()).cues[0].answer, op === "original" ? "90 deg" : "90 degrees (W1)");
		}
	}
	const chats = store.listChats().map(({ id }) => {
		const chat = store.getChat(id);
		return { id, title: chat.title, messages: chat.messages.map(m => m.id) };
	}).sort((a, b) => a.id.localeCompare(b.id));
	let destination;
	if (op === "export" || op === "return") {
		const { switchProfile } = await load("src/server/profile-switch.ts");
		const req = op === "export" ? { direction: "out", name: "out" } : { direction: "back", name: "in", from: "out" };
		const preview = await switchProfile(req);
		for (const id of [teach, practice]) {
			const item = preview.items.find(i => i.id === `core-plugin-data/session-notes/${id}.md`);
			assert.equal(item?.result, "usable");
			assert.equal(item?.reason, undefined);
		}
		destination = (await switchProfile({ ...req, revision: preview.revision })).destination;
	}
	fs.writeFileSync(result, JSON.stringify({ chats, migration: boot?.migration.status, destination }));
} finally {
	await host?.dispose();
	if (boot) {
		(await load("src/store/sqlite/db.ts")).closeAllAppDbs();
		boot.lease.release();
	}
}
