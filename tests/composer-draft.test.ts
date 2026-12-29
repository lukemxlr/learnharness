import assert from "node:assert/strict";
import { test } from "node:test";
import { clearComposerDrafts, composerDraft, DRAFT_TTL } from "../components/composer-draft.ts";

function tab() {
	const data = new Map<string, string>();
	return {
		get length() { return data.size; },
		key: (n: number) => [...data.keys()][n] ?? null,
		getItem: (key: string) => data.get(key) ?? null,
		setItem: (key: string, value: string) => { data.set(key, value); },
		removeItem: (key: string) => { data.delete(key); },
		clear: () => data.clear(),
	};
}

test("side, question text and staged images are scoped to one occurrence and expire together", () => {
	const storage = tab();
	let now = 100;
	const open = () => composerDraft("alice", "one", storage, () => now);
	const id = "1".repeat(64);
	const image = { id, filename: "drawing.png", url: "/api/attachments/" + id, mimeType: "image/png", kind: "image", sizeBytes: 120 } as const;
	open().save("main");
	open().field("side", "q").save("side");
	open().field("answer", "q").save("answer");
	open().field("images", "q").saveImages([image]);
	assert.equal(open().read(), "main");
	assert.equal(open().field("side", "q").read(), "side");
	assert.equal(open().field("answer", "q").read(), "answer");
	assert.equal(open().field("answer", "other").read(), "");
	assert.deepEqual(open().field("images", "q").images(), [image]);
	assert.deepEqual(open().field("images", "other").images(), []);
	open().field("images", "q").saveImages([]);
	assert.deepEqual(open().field("images", "q").images(), []);
	open().field("images", "q").saveImages([image]);
	now += DRAFT_TTL;
	assert.equal(open().field("side", "q").read(), "");
	assert.deepEqual(open().field("images", "q").images(), []);
	assert.equal(storage.length, 0);
});

test("image drafts reject foreign URLs, omit extra data and clear with all private fields", () => {
	const storage = tab();
	const draft = composerDraft("user", "chat", storage);
	const images = draft.field("images", "one");
	const id = "b".repeat(64);
	const image = { id, filename: "drawing.png", url: "/api/attachments/" + id, mimeType: "image/png", kind: "image", sizeBytes: 120, data: "not-for-storage" } as const;
	images.saveImages([image]);
	const key = storage.key(0)!;
	const raw = storage.getItem(key)!;
	assert.ok(!raw.includes(image.data));
	storage.setItem(key, raw.replace(image.url, "https://example.org/image"));
	assert.deepEqual(images.images(), []);
	images.saveImages([image]);
	draft.field("side", "one").save("unsent");
	draft.field("answer", "one").save("unsent");
	assert.equal(storage.length, 3);
	clearComposerDrafts(storage);
	assert.equal(storage.length, 0);
});

test("reload preserves confirmed text only for the same login, tab and chat", () => {
	const storage = tab();
	const draft = composerDraft("alice", "one", storage);
	draft.save("  First\nsecond  ");
	assert.equal(composerDraft("alice", "one", storage).read(), "  First\nsecond  ");
	assert.equal(composerDraft("alice", "two", storage).read(), "");
	assert.equal(composerDraft("alice", "one", tab()).read(), "");
	assert.equal(composerDraft("bob", "one", storage).read(), "");
});

test("refusal preserves text and a delayed acceptance cannot clear a retyped revision", () => {
	const storage = tab();
	const first = composerDraft("alice", "one", storage);
	first.save("same");
	const sent = first.revision();
	assert.equal(first.read(), "same");
	const reopened = composerDraft("alice", "one", storage);
	reopened.save("same");
	first.accept(sent);
	assert.equal(reopened.read(), "same");
	reopened.accept(reopened.revision());
	assert.equal(reopened.read(), "");
});

test("discard, expiry and logout clear only composer drafts", () => {
	const storage = tab();
	storage.setItem("other", "keep");
	let now = 100;
	const draft = composerDraft("alice", "one", storage, () => now);
	draft.save("erase");
	draft.save("");
	assert.equal(draft.read(), "");
	draft.save("old");
	now += DRAFT_TTL;
	assert.equal(draft.read(), "");
	draft.save("logout");
	composerDraft("alice", "two", storage).save("another");
	clearComposerDrafts(storage);
	assert.equal(storage.length, 1);
	assert.equal(storage.getItem("other"), "keep");
});

test("local files and invalid or unavailable storage cannot leak or resurrect earlier text", () => {
	const storage = tab();
	const draft = composerDraft("alice", "one", storage);
	for (const path of ["`C:\\Users\\Test\\secret.txt`", "/home/me/file", "file:///tmp/x", "~/secret", "\\\\host\\share\\x"]) {
		draft.save("earlier");
		draft.save("see " + path);
		assert.equal(storage.length, 0);
	}
	draft.save("https://example.org/study");
	assert.equal(draft.read(), "https://example.org/study");
	storage.setItem(storage.key(0)!, "bad json");
	assert.equal(draft.read(), "");
	storage.setItem = () => { throw new Error("quota"); };
	draft.save("unavailable");
	assert.equal(draft.read(), "");
});

const idA = "a".repeat(64);
const photo = { id: idA, filename: "A.png", url: "/api/attachments/" + idA, mimeType: "image/png", kind: "image", sizeBytes: 120 } as const;

test("Practice validates metadata and isolates the chat, tab and login", () => {
	const storage = tab();
	const slot = composerDraft("alice", "one", storage).practice("p");
	slot.saveText("25");
	const extra = { ...photo, data: "RAW_BYTES" };
	slot.saveAttachments([extra]);
	assert.deepEqual(slot.read().attachments, [photo]);
	assert.ok(!storage.getItem(storage.key(0)!)!.includes("RAW_BYTES"));
	assert.equal(composerDraft("alice", "two", storage).practice("p").read().text, "");
	assert.equal(composerDraft("alice", "one", tab()).practice("p").read().text, "");
	for (const bad of [{ ...photo, url: "https://example.org" }, { ...photo, filename: "../a" }]) {
		slot.saveAttachments([bad]);
		assert.deepEqual(slot.read().attachments, []);
		assert.equal(slot.read().text, "25");
	}
	slot.saveText("C:\\private\\test");
	assert.equal(slot.read().text, "");
	slot.saveText("25");
	assert.equal(composerDraft("bob", "one", storage).practice("p").read().text, "");
	assert.equal(slot.read().text, "");
	slot.saveText("25");
	storage.setItem(storage.key(0)!, "{");
	assert.equal(slot.read().text, "");
	slot.saveText("25");
	clearComposerDrafts(storage);
	assert.equal(slot.read().text, "");
	for (const broken of [{ ...tab(), getItem() { throw Error(); } }, { ...tab(), setItem() { throw Error(); } }]) {
		const unavailable = composerDraft("alice", "one", broken).practice("p");
		unavailable.saveText("25");
		unavailable.saveAttachments([photo]);
		assert.equal(unavailable.read().text, "");
	}
});

test("Practice confirms text and selection independently, including reselection", () => {
	const slot = composerDraft("alice", "one", tab()).practice("p");
	slot.saveText("25");
	const textOnly = slot.read();
	slot.saveAttachments([photo]);
	slot.accept(textOnly);
	assert.deepEqual(slot.read().attachments, [photo]);
	slot.saveText("26");
	const sent = slot.read();
	slot.saveAttachments([]);
	assert.equal(slot.read().text, "26");
	slot.saveAttachments([photo]);
	slot.accept(sent);
	slot.accept(sent);
	assert.deepEqual(slot.read().attachments, [photo]);
	assert.equal(slot.read().text, "");
	const again = slot.read();
	slot.saveText("new");
	slot.accept(again);
	assert.equal(slot.read().text, "new");
	assert.deepEqual(slot.read().attachments, []);
});

test("practice keeps selected references by occurrence and expires without refresh on read", () => {
  const storage = tab();
  let now = 100;
  const open = () => composerDraft("alice", "one", storage, () => now);
  const a = JSON.stringify(["m1", 0, "p1", "problem"]);
  const b = JSON.stringify(["m2", 0, "p1", "problem"]);
  const id = "a".repeat(64), pdfId = "b".repeat(64);
  const image = { id, filename: "A.png", url: "/api/attachments/" + id,
    mimeType: "image/png", kind: "image", sizeBytes: 120 } as const;
  const pdf = { id: pdfId, filename: "Blatt.pdf", url: "/api/attachments/" + pdfId,
    mimeType: "application/pdf", kind: "pdf", sizeBytes: 240 } as const;
  open().practice(a).saveText("  17 + 3\n+ 5  ");
  open().practice(a).saveAttachments([image, pdf]);
  assert.equal(open().practice(a).read().text, "  17 + 3\n+ 5  ");
  assert.deepEqual(open().practice(a).read().attachments, [image, pdf]);
  assert.equal(open().practice(b).read().text, "");
  assert.deepEqual(open().practice(b).read().attachments, []);
  now += DRAFT_TTL - 1;
  assert.equal(open().practice(a).read().attachments.length, 2);
  now++;
  assert.equal(open().practice(a).read().text, "");
  assert.deepEqual(open().practice(a).read().attachments, []);
});

test("reopening a session retires obsolete Practice slots without touching other fields or sessions", () => {
	const storage = tab();
	const open = () => composerDraft("alice", "one", storage);
	const other = composerDraft("alice", "other", storage);
	const previous = JSON.stringify(["a", 0, "p", "problem"]);
	const current = JSON.stringify(["b", 0, "p", "problem"]);
	open().save("main");
	open().practice(previous).saveText("old");
	open().practice(current).saveText("new");
	other.practice(previous).saveText("other");
	open().retainPractice(current, [previous]);
	assert.equal(open().practice(previous).read().text, "old");
	open().retainPractice(current);
	assert.equal(open().practice(previous).read().text, "");
	assert.equal(open().practice(current).read().text, "new");
	open().retainPractice(null);
	assert.equal(open().practice(current).read().text, "");
	assert.equal(open().read(), "main");
	assert.equal(other.practice(previous).read().text, "other");
});

test("practice accepts only the captured revision, even for retyped text", () => {
  const storage = tab();
  const open = () => composerDraft("alice", "one", storage).practice("p");
  open().saveText("25");
  const sent = open().read();
  open().saveText("");
  open().saveText("25");
  const newer = open().read();
  assert.notEqual(newer.textRevision, sent.textRevision);
  open().accept(sent);
  assert.equal(open().read().text, "25");
  open().accept(newer);
  assert.equal(open().read().text, "");
});

test("late acceptance after expiry reaches restored parts but spares a new selection", () => {
	for (const reselect of [false, true]) {
		let now = 1;
		const storage = tab();
		const open = () => composerDraft("a", "chat", storage, () => now).practice("p");
		const original = open();
		original.saveText("25");
		original.saveAttachments([photo]);
		const sent = original.read();
		const reopened = open();
		reopened.read();
		const events: unknown[] = [];
		const stop = reopened.onAccepted(parts => events.push(parts));
		try {
			now += DRAFT_TTL;
			assert.equal(open().read().text, "");
			if (reselect) {
				reopened.saveAttachments([]);
				reopened.saveAttachments([photo]);
			}
			original.accept(sent);
			original.accept(sent);
			assert.deepEqual(events, [{ text: true, attachments: !reselect }]);
			assert.deepEqual(open().read().attachments, reselect ? [photo] : []);
		} finally { stop(); }
	}
});

test("late acceptance reaches only the reopened matching task and unchanged parts", () => {
	const storage = tab();
	const open = () => composerDraft("a", "chat", storage);
	const original = open().practice("p");
	original.saveText("25");
	original.saveAttachments([photo]);
	const sent = original.read();
	const reopened = open().practice("p");
	reopened.read();
	const events: unknown[] = [];
	const stop = reopened.onAccepted(parts => events.push(parts));
	const other = open().practice("q").onAccepted(() => assert.fail("wrong task"));
	reopened.saveText("new");
	original.accept(sent);
	original.accept(sent);
	assert.deepEqual(events, [{ text: false, attachments: true }]);
	stop();
	other();
	original.accept(reopened.read());
	assert.equal(events.length, 1);
});
