import { test } from "node:test";
import assert from "node:assert/strict";
import { applyDeviceChanges, deviceChanges, readDeviceChanges, type AppearanceSettings } from "../src/core/index.ts";
import { parseAppearanceSettingsBody } from "../src/server/settings-body.ts";

test("C06: device deltas inherit later shared edits at individual color and typography keys", () => {
	const shared: AppearanceSettings = {
		theme: "default",
		transcriptMaxWidth: 60,
		colors: { accent: "#aaaaaa" },
		mdRendering: { headingWeight: 700 },
	};
	const tablet = deviceChanges(shared, {
		...shared,
		theme: "rose-pine-dawn",
		paper: "warm",
		transcriptMaxWidth: undefined,
		mdRendering: { headingWeight: 900 },
	});
	const pc = deviceChanges(shared, { ...shared, paper: "cool", contrast: "high" });
	const edited: AppearanceSettings = {
		...shared,
		colors: { accent: "#bbbbbb" },
		density: "compact",
		mdRendering: { headingWeight: 700, boldColor: "#cccccc" },
	};
	const applied = applyDeviceChanges(edited, readDeviceChanges(JSON.stringify(tablet)))!;
	assert.equal(applied.transcriptMaxWidth, undefined);
	assert.equal(applied.theme, "rose-pine-dawn");
	assert.equal(applied.density, "compact");
	assert.equal(applied.colors?.accent, "#bbbbbb");
	assert.deepEqual(applied.mdRendering, { headingWeight: 900, boldColor: "#cccccc" });
	assert.equal(applyDeviceChanges(edited, {})!.paper, undefined);
	assert.equal(applyDeviceChanges(edited, pc)!.paper, "cool");
	assert.equal(shared.transcriptMaxWidth, 60);
});

test("C06: malformed storage and invalid settings cannot inject style choices", () => {
	assert.deepEqual(readDeviceChanges("{"), {});
	assert.deepEqual(applyDeviceChanges({}, { paper: "invalid", density: 7 }), {});
	assert.equal(parseAppearanceSettingsBody({ contrast: "invalid" }).ok, false);
	assert.equal(
		parseAppearanceSettingsBody({ colorMode: "system", density: "spacious", paper: "warm", contrast: "high" }).ok,
		true,
	);
});
