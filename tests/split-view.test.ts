import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { FACTORY_SETTINGS, SPLIT_VIEW_MIN_WIDTH_PX, resolveSettings, sanitizeUserSettings } from "../src/core/index.ts";
import { parseAppearanceSettingsBody } from "../src/server/settings-body.ts";
import { resolveAppearance } from "../components/settings/appearance.tsx";

it("split view defaults OFF and resolves an explicit choice on both paths", () => {
	assert.equal(FACTORY_SETTINGS.appearance.splitView, false);
	assert.equal(resolveSettings(null).appearance.splitView, false);
	assert.equal(resolveAppearance(undefined).splitView, false);
	assert.equal(resolveSettings({ version: 1, appearance: { splitView: true } }).appearance.splitView, true);
	assert.equal(resolveAppearance({ splitView: true }).splitView, true);
	assert.equal(SPLIT_VIEW_MIN_WIDTH_PX, 1100);
});

it("the setting is a strict boolean on write and dropped when malformed on read", () => {
	assert.deepEqual(parseAppearanceSettingsBody({ splitView: true }), { ok: true, settings: { splitView: true } });
	const bad = parseAppearanceSettingsBody({ splitView: "yes" });
	assert.equal(bad.ok, false);
	if (!bad.ok) assert.equal(bad.error, "splitView must be a boolean");
	assert.equal(sanitizeUserSettings({ version: 1, appearance: { splitView: "yes" } })?.appearance?.splitView, undefined);
});

it("the stylesheet puts the transcript in the left half and the dock in the right half", () => {
	const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
	assert.match(css, /\.lh-split-transcript \{[^}]*max-width: var\(--lh-split-column\);[^}]*margin-left: max\(0px, calc\(25% - var\(--lh-split-column\) \/ 2\)\);/s);
	assert.match(css, /\.lh-split-dock \{[^}]*left: 50%;[^}]*top: 0;[^}]*justify-content: flex-end;/s);
});

it("the chat page gates split view on the setting, the window width and a docked question", () => {
	const chat = readFileSync(new URL("../components/chat.tsx", import.meta.url), "utf8");
	assert.match(chat, /const split = splitAppearance\.splitView && splitWide && splitStarted;/);
	assert.match(chat, /useMediaQuery\(`\(min-width: \$\{SPLIT_VIEW_MIN_WIDTH_PX\}px\)`\)/);
	assert.match(chat, /data-testid="split-view-toggle"/);
	assert.match(chat, /min-\[1100px\]:flex/, "the toggle is hidden below the split breakpoint");
});
