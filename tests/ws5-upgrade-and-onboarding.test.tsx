import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PhaseChip, PhaseDivider } from "../components/phase-divider.tsx";

const require = createRequire(import.meta.url);
const remoteConfig = require("../electron/remote-config.cjs") as {
	hasExistingLocalProfile: (userDataDir: string) => boolean;
	resolveInitialRemoteConfig: (userDataDir: string) => { mode: string; serverUrl: string | null };
	readRemoteConfig: (userDataDir: string) => { mode: string; serverUrl: string | null };
	writeRemoteConfig: (userDataDir: string, cfg: { mode: "local" | "remote"; serverUrl?: string }) => { mode: string };
};

describe("WS-5 v0.7 Upgrade Auto-Detect, Onboarding & UX Polish", () => {
	it("auto-migrates existing v0.7 local desktop profile (auth.json or non-empty data/) to mode='local' while keeping brand-new installs unset", () => {
		const freshDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-ws5-fresh-"));
		const v07Dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-ws5-v07-"));
		const v07AuthDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-ws5-v07auth-"));
		try {
			// Brand-new install stays unset (will show setup.html)
			assert.equal(remoteConfig.hasExistingLocalProfile(freshDir), false);
			assert.equal(remoteConfig.resolveInitialRemoteConfig(freshDir).mode, "unset");
			assert.equal(fs.existsSync(path.join(freshDir, "remote-config.json")), false);

			// Existing v0.7 install with data/chats/ auto-detects and persists mode='local'
			fs.mkdirSync(path.join(v07Dir, "data", "chats"), { recursive: true });
			fs.writeFileSync(path.join(v07Dir, "data", "chats", "chat_old.json"), "{}");
			assert.equal(remoteConfig.hasExistingLocalProfile(v07Dir), true);
			const migrated = remoteConfig.resolveInitialRemoteConfig(v07Dir);
			assert.equal(migrated.mode, "local");
			assert.equal(remoteConfig.readRemoteConfig(v07Dir).mode, "local", "Persisted remote-config.json as local");

			// Existing v0.7 install with auth.json also auto-migrates to mode='local'
			fs.writeFileSync(path.join(v07AuthDir, "auth.json"), JSON.stringify({ OPENAI_API_KEY: "sk-test" }));
			assert.equal(remoteConfig.resolveInitialRemoteConfig(v07AuthDir).mode, "local");
		} finally {
			fs.rmSync(freshDir, { recursive: true, force: true });
			fs.rmSync(v07Dir, { recursive: true, force: true });
			fs.rmSync(v07AuthDir, { recursive: true, force: true });
		}
	});

	it("renders student-friendly Warm-up / Plan steps copy and light-mode legible ChatGPT mark", () => {
		const chipHtml = renderToStaticMarkup(React.createElement(PhaseChip, { phase: "probe" }));
		assert.ok(chipHtml.includes("Warm-up"));
		assert.equal(chipHtml.includes("Probing"), false);

		const divHtml = renderToStaticMarkup(React.createElement(PhaseDivider, { phase: "plan", nodeCount: 4 }));
		assert.ok(divHtml.includes("Plan · 4 steps"));
		assert.equal(divHtml.includes("nodes"), false);

		const chatgptSrc = fs.readFileSync(
			path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "../components/settings/chatgpt-connection.tsx"),
			"utf8",
		);
		assert.ok(chatgptSrc.includes("invert dark:invert-0"), "ChatGPT white SVG mark must invert in light mode");

		const setupSrc = fs.readFileSync(
			path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "../components/setup-dialog.tsx"),
			"utf8",
		);
		assert.ok(setupSrc.includes("overflow-y-auto px-6 py-5"), "Stage 1 keys view must scroll on compact/iPad viewports");
		assert.ok(setupSrc.includes("Main Tutor") && setupSrc.includes("Fast Assistants") && setupSrc.includes("PDF & Diagrams"));
	});
});
