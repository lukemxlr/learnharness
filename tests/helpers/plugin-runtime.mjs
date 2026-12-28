// Each step runs in a fresh process. Only the package root is redirected.
// Keep the fork's actual core catalog, manifest gate, stores and plugin host.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { PATHS } from "../../config.ts";
import { parsePluginManifest } from "../../src/core/plugins.ts";
import { isPluginHostError } from "../../src/server/plugin-host.ts";

const [phase, step] = process.argv.slice(2);
const home = path.dirname(PATHS.data);
assert.ok(path.basename(home).startsWith("lh-p1-") && path.basename(PATHS.data) === "data");
assert.ok(["save", "disable", "reactivate"].includes(step));
const version = JSON.parse(fs.readFileSync(path.join(PATHS.root, "package.json"))).version;
PATHS.root = home;
const shared = ["coding-questions", "drawing-pad", "flashcards", "rich-code-blocks", "session-notes"];
for (const id of shared) {
	const manifest = JSON.parse(fs.readFileSync(path.join(home, "core-plugins", id, "manifest.json")));
	const check = () => parsePluginManifest(manifest, id, version);
	assert.equal(manifest.minAppVersion, id === "session-notes" ? "0.9.0" : "0.4.1");
	check();
}
const sessionId = "chat_mxykfdd5_ff7740eb";
const note = path.join(PATHS.data, `core-plugin-data/session-notes/${sessionId}.md`);
const original = fs.readFileSync(`tests/fixtures/upstream-v0.9.3/core-plugin-data/session-notes/${sessionId}.md`);
const updatedNote = original.toString("utf8") + "\n\nUpdated in P1";
const boot = (await import("../../src/server/profile-bootstrap.ts")).bootstrapProfileStorage(PATHS.data);
assert.ok(boot.ok, boot.error);
let host, ui;
try {
	host = await (await import("../../src/server/plugins.ts")).getPluginHost();
	assert.deepEqual(host.list().map(p => p.id).sort(), shared);
	if (phase === "frontend") ui = await (await import("./plugin-browser.mjs")).frontend(host, home);
	const settings = id => host.call(id, id === "flashcards" ? "get-state" : "get-settings", {});
	const settingsIds = ["drawing-pad", "flashcards", "rich-code-blocks"];
	const readNote = () => host.call("session-notes", "read-note", { sessionId });
	async function verify(enabled) {
		assert.ok(host.list().every(p => p.enabled === enabled));
		const question = host.resolveQuestionType("coding-questions", "code", 1);
		assert.equal(question.status, enabled ? "available" : "unavailable");
		assert.equal(host.resolveProblemType("coding-questions", "code", 1).status, question.status);
		if (!enabled) {
			const disabled409 = error => isPluginHostError(error) && error.status === 409 && /disabled or unavailable/.test(error.message);
			for (const id of settingsIds) await assert.rejects(settings(id), disabled409);
			await assert.rejects(readNote(), disabled409);
			await assert.rejects(host.call("session-notes", "save-note", {
				sessionId, text: "Blocked while disabled", expected: null,
			}), disabled409);
		} else {
			assert.equal((await settings("drawing-pad")).imageScale, 68);
			assert.equal((await settings("rich-code-blocks")).technicalDiagrams, true);
			const state = await settings("flashcards");
			assert.ok(state.decks.some(deck => deck.name === "P1 deck"));
			assert.ok(state.propositions.some(p => p.cues.some(c => c.answer === "90 deg")));
			assert.equal((await readNote()).text, updatedNote);
		}
		await ui?.check(enabled, step, updatedNote);
	}
	if (step === "save") {
		assert.equal((await settings("drawing-pad")).imageScale, 71);
		assert.equal((await settings("rich-code-blocks")).technicalDiagrams, false);
		const initialNote = await readNote();
		assert.equal(initialNote.text, original.toString("utf8"));
		const saved = await host.call("session-notes", "save-note", {
			sessionId, text: updatedNote, expected: initialNote.revision,
		});
		assert.equal(saved.status, "saved");
		assert.equal((await host.call("session-notes", "save-note", {
			sessionId, text: "Stale write", expected: initialNote.revision,
		})).status, "conflict");
		await host.call("drawing-pad", "set-image-scale", { imageScale: 68 });
		await host.call("rich-code-blocks", "set-family", { family: "technicalDiagrams", enabled: true });
		await host.call("flashcards", "create-deck", { name: "P1 deck" });
	}
	await verify(step !== "reactivate");
	if (step !== "save") {
		for (const id of shared) await host.setEnabled(id, step === "reactivate");
		await verify(step === "reactivate");
	}
} finally {
	await ui?.close();
	await host?.dispose();
	(await import("../../src/store/sqlite/db.ts")).closeAllAppDbs();
	boot.lease.release();
}
assert.equal(fs.readFileSync(note, "utf8"), updatedNote);
