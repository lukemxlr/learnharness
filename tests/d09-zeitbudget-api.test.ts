import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, it } from "node:test";
import type { RecommendationsByBudget, RecommendedAction } from "../src/core/contracts/activity.ts";

// Contract type check: presets are guaranteed arrays, custom durations may be absent.
type AssertTrue<T extends true> = T;
type _PresetRequired = AssertTrue<undefined extends RecommendationsByBudget["25"] ? false : RecommendationsByBudget["25"] extends RecommendedAction[] ? true : false>;
type _UnlimitedRequired = AssertTrue<undefined extends RecommendationsByBudget["unlimited"] ? false : RecommendationsByBudget["unlimited"] extends RecommendedAction[] ? true : false>;
type _CustomOptional = AssertTrue<undefined extends RecommendationsByBudget["37"] ? true : false>;
const _typeCheck: [_PresetRequired, _UnlimitedRequired, _CustomOptional] = [true, true, true];
void _typeCheck;

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-d09-"));
process.env.LH_DATA_DIR = tempDir;
process.env.LH_AUTH_FILE = path.join(tempDir, "auth.json");

const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { closeAllAppDbs } = await import("../src/store/sqlite/db.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
bootstrapProfileStorage(tempDir);

const { GET: dashboard } = await import("../app/api/dashboard/route.ts");
const { GET: learner } = await import("../app/api/learner/recommendations/route.ts");

after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	fs.rmSync(tempDir, { recursive: true, force: true });
});

it("returns recommendations for the actual requested budget on both endpoints", async () => {
	const query = "?budget=37";
	const today = await (await dashboard(new Request("http://localhost/api/dashboard" + query))).json();
	const next = await (await learner(new Request("http://localhost/api/learner/recommendations" + query))).json();
	assert.deepEqual(today.recommendationsByBudget, next.recommendations);
	for (const key of ["10", "25", "45", "60", "90", "unlimited", "37"]) {
		assert.ok(Array.isArray(today.recommendationsByBudget[key]), `expected budget key ${key}`);
	}
	assert.equal(today.recommendationsByBudget["0"], undefined);
	const unlimited = await (await dashboard(new Request("http://localhost/api/dashboard?budget=unlimited"))).json();
	assert.ok(Array.isArray(unlimited.recommendationsByBudget.unlimited));
	assert.equal(unlimited.recommendationsByBudget["37"], undefined);
	for (const invalid of ["0", "-3", "1.5", "1441", "abc"]) {
		const response = await (await dashboard(new Request(`http://localhost/api/dashboard?budget=${invalid}`))).json();
		assert.equal(response.recommendationsByBudget[invalid], undefined, `ignores invalid budget ${invalid}`);
		for (const key of ["10", "25", "45", "60", "90", "unlimited"]) {
			assert.ok(Array.isArray(response.recommendationsByBudget[key]));
		}
	}
});
