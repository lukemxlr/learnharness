import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_PINS, readPins, movePin, visiblePins } from "../components/sidebar-pins.ts";

test("sidebar pins keep intentional empty lists and reject broken or reserved shortcuts", () => {
	assert.deepEqual(readPins(null), DEFAULT_PINS);
	assert.deepEqual(readPins("bad"), DEFAULT_PINS);
	assert.deepEqual(readPins("{}"), DEFAULT_PINS);
	assert.deepEqual(readPins("[]"), []);
	assert.deepEqual(readPins('["today","graph","graph","all","library"]'), ["graph", "library"]);
});

test("disabled plugins retain their slot without duplicates or pinning new placements", () => {
	const saved = readPins('["goals","plugin:notes/open","progress"]');
	const active = ["progress", "goals", "plugin:other/open"];
	assert.deepEqual(visiblePins(saved, active), ["goals", "progress"]);
	const reordered = movePin(saved, active, "progress", -1);
	assert.deepEqual(reordered, ["progress", "plugin:notes/open", "goals"]);
	assert.deepEqual(visiblePins(reordered, [...active, "plugin:notes/open"]), reordered);
	assert.deepEqual(movePin(saved, active, "goals", -1), saved);
	assert.deepEqual(movePin(saved, active, "missing", 1), saved);
});
