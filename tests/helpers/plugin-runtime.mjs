// Each step runs in a fresh process. Only the package root is redirected.
// Keep the fork's actual core catalog, manifest gate, stores and plugin host.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { PATHS } from "../../config.ts";
import { parsePluginManifest } from "../../src/core/plugins.ts";

const [phase, step] = process.argv.slice(2);
const home = path.dirname(PATHS.data);
assert.ok(path.basename(home).startsWith("lh-p1-") && path.basename(PATHS.data) === "data");
assert.ok(["save", "disable", "reactivate"].includes(step));
const version = JSON.parse(fs.readFileSync(path.join(PATHS.root, "package.json"))).version;
PATHS.root = home;
const shared = ["coding-questions", "drawing-pad", "flashcards", "rich-code-blocks"];
for (const id of [...shared, "session-notes"]) {
	const manifest = JSON.parse(fs.readFileSync(path.join(home, "core-plugins", id, "manifest.json")));
	const check = () => parsePluginManifest(manifest, id, version);
	assert.equal(manifest.minAppVersion, id === "session-notes" ? "0.9.0" : "0.4.1");
	if (id === "session-notes") assert.throws(check, /Requires LearnHarness 0\.9\.0 or newer/);
	else check();
}
const note = path.join(PATHS.data, "core-plugin-data/session-notes/chat_mxykfdd5_ff7740eb.md");
const original = fs.readFileSync("tests/fixtures/upstream-v0.9.3/core-plugin-data/session-notes/chat_mxykfdd5_ff7740eb.md");
const boot = (await import("../../src/server/profile-bootstrap.ts")).bootstrapProfileStorage(PATHS.data);
assert.ok(boot.ok, boot.error);
let host, ui;
try {
	host = await (await import("../../src/server/plugins.ts")).getPluginHost();
	assert.deepEqual(host.list().map(p => p.id).sort(), shared);
	await assert.rejects(host.call("session-notes", "read-note", { sessionId: "chat_mxykfdd5_ff7740eb" }), /Unknown plugin/);
	await assert.rejects(host.call("session-notes", "save-note", {
		sessionId: "chat_mxykfdd5_ff7740eb", expected: null, text: "Must not replace the original",
	}), /Unknown plugin/);
	if (phase === "frontend") ui = await (await import("./plugin-browser.mjs")).frontend(host, home);
	const settings = id => host.call(id, id === "flashcards" ? "get-state" : "get-settings", {});
	async function verify(enabled) {
		assert.ok(host.list().every(p => p.enabled === enabled));
		const question = host.resolveQuestionType("coding-questions", "code", 1);
		assert.equal(question.status, enabled ? "available" : "unavailable");
		assert.equal(host.resolveProblemType("coding-questions", "code", 1).status, question.status);
		if (!enabled) {
			for (const id of shared.slice(1)) await assert.rejects(settings(id), /disabled or unavailable/);
		} else {
			assert.equal((await settings("drawing-pad")).imageScale, 68);
			assert.equal((await settings("rich-code-blocks")).technicalDiagrams, true);
			const state = await settings("flashcards");
			assert.ok(state.decks.some(deck => deck.name === "P1 deck"));
			assert.ok(state.propositions.some(p => p.cues.some(c => c.answer === "90 deg")));
		}
		await ui?.check(enabled, step);
	}
	if (step === "save") {
		assert.equal((await settings("drawing-pad")).imageScale, 71);
		assert.equal((await settings("rich-code-blocks")).technicalDiagrams, false);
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
assert.deepEqual(fs.readFileSync(note), original);
