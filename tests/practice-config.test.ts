import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultPractice, parsePracticeConfig } from "../src/core/practice-config.ts";

test("reject malformed settings before a session is created", () => {
	for (const change of [{ count: 0 }, { minutes: -1 }, { difficulty: "Auto" }, { formats: ["recall"] }, {source: "private"}]) {
		assert.throws(() => parsePracticeConfig({...defaultPractice,...change}));
	}
});
