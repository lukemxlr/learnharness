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
