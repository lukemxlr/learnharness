import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { DEFAULT_THEME, FACTORY_SETTINGS, resolveSettings, sanitizeUserSettings } from "../src/core/index.ts";
import { parseAppearanceSettingsBody } from "../src/server/settings-body.ts";
import { appearanceVars, resolveAppearance } from "../components/settings/appearance.tsx";

it("balanced line breaks default ON in factory, existing records and both resolution paths", () => {
	assert.equal(FACTORY_SETTINGS.appearance.balancedLineBreaks, true);
	for (const appearance of [undefined, {}, { proseFontSize: 20 }]) {
		assert.equal(resolveSettings({ version: 1, appearance }).appearance.balancedLineBreaks, true);
		assert.equal(resolveAppearance(appearance).balancedLineBreaks, true);
	}
	assert.equal(resolveSettings({ version: 1, appearance: { balancedLineBreaks: false } }).appearance.balancedLineBreaks, false);
});

it("the setting is a strict boolean on write and dropped when malformed on read", () => {
	assert.deepEqual(parseAppearanceSettingsBody({ balancedLineBreaks: false }), { ok: true, settings: { balancedLineBreaks: false } });
	const bad = parseAppearanceSettingsBody({ balancedLineBreaks: "no" });
	assert.equal(bad.ok, false);
	if (!bad.ok) assert.equal(bad.error, "balancedLineBreaks must be a boolean");
	assert.equal(sanitizeUserSettings({ version: 1, appearance: { balancedLineBreaks: "no" } })?.appearance?.balancedLineBreaks, undefined);
});

it("on keeps the stylesheet's pretty/balance; off sets only the two wrap tokens back to plain wrapping", () => {
	const on = appearanceVars(resolveAppearance(undefined), DEFAULT_THEME);
	const off = appearanceVars(resolveAppearance({ balancedLineBreaks: false }), DEFAULT_THEME);
	assert.equal(on["--lh-prose-wrap"], undefined);
	assert.equal(on["--lh-heading-wrap"], undefined);
	assert.deepEqual(off, { ...on, "--lh-prose-wrap": "wrap", "--lh-heading-wrap": "wrap" });
});

it("the stylesheet applies the tokens to rendered prose only, with pretty/balance defaults and no justification", () => {
	const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
	assert.match(css, /\.lh-prose :where\(p, li, blockquote, td, th\) \{\s*text-wrap: var\(--lh-prose-wrap, pretty\);/);
	assert.match(css, /\.lh-prose :where\(h1, h2, h3, h4, h5, h6\) \{\s*text-wrap: var\(--lh-heading-wrap, balance\);/);
	assert.doesNotMatch(css, /text-align:\s*justify/);
});
