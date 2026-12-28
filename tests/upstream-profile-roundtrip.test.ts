import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";

const reference = "0f4252e283bce5b37b1f91fe8e6f505287e307d5";
const upstream = process.env.LH_W1_UPSTREAM;
const fixture = path.resolve("tests/fixtures/upstream-v0.9.3");
const worker = path.resolve("tests/helpers/upstream-profile.mjs");

function scenario(t: TestContext) {
	const root = mkdtempSync(path.join(tmpdir(), "lh-w1-"));
	t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
	function copy(name: string, source = fixture) {
		const target = path.join(root, name);
		cpSync(source, target, { recursive: true, errorOnExist: true, force: false });
		return target;
	}
	// Each invocation starts a new process. No cached stores or open SQLite
	// handles can make an otherwise unreadable profile appear to work.
	function run(data: string, operation: string, cwd = process.cwd()) {
		const result = path.join(root, operation + ".json");
		execFileSync(process.execPath, ["--import", "tsx", worker, operation, result], {
			cwd, timeout: 90_000, stdio: "inherit",
			env: {
				...process.env, NODE_ENV: "test", LH_IGNORE_ENV_KEYS: "1",
				LH_DATA_DIR: data, LH_AUTH_FILE: path.join(root, "auth.json"),
			},
		});
		return JSON.parse(readFileSync(result, "utf8"));
	}
	return { copy, run, root };
}

test("v0.9.3 profile imports into SQLite and fork edits survive a cold restart", (t) => {
	const { copy, run } = scenario(t);
	const data = copy("fork");
	const edited = run(data, "import");
	assert.equal(edited.migration, "migrated");
	const restarted = run(data, "restart");
	assert.equal(restarted.migration, "skipped_target_exists");
	assert.deepEqual(restarted.chats, edited.chats);
});

test("v0.9.3 opens the current export while blind copies show stale or empty history", {
	skip: upstream ? false : "UNVERIFIED: set LH_W1_UPSTREAM to a prepared v0.9.3 checkout",
}, (t) => {
	assert.ok(upstream);
	const git = (...args: string[]) => execFileSync("git", args, { cwd: upstream, encoding: "utf8" }).trim();
	assert.equal(git("rev-parse", "HEAD"), reference);
	assert.equal(git("status", "--porcelain", "--untracked-files=normal"), "", "Use a clean reference checkout");
	t.diagnostic("LearnHarness v0.9.3 @ " + reference);
	const { copy, run, root } = scenario(t);
	const original = copy("original");
	const before = run(original, "original", upstream);
	const fork = copy("fork", original);
	const edited = run(fork, "import-card");
	assert.equal(edited.migration, "migrated");
	assert.deepEqual(run(fork, "restart-card").chats, edited.chats);
	const profile = run(fork, "export").destination;
	assert.deepEqual(run(profile, "exported", upstream).chats, edited.chats);
	const continued = run(profile, "continue", upstream);
	assert.deepEqual(run(profile, "reopen-notes", upstream).chats, continued.chats);
	const returnedProfile = run(fork, "return").destination;
	assert.deepEqual(run(returnedProfile, "returned-card").chats, continued.chats);
	const reopened = run(returnedProfile, "returned-reopen");
	assert.equal(reopened.migration, "skipped_target_exists");
	assert.deepEqual(reopened.chats, continued.chats);

	// Keep the blind-copy controls independent of the positive export path.
	const back = copy("back", fork);
	const stale = run(back, "stale", upstream);
	assert.deepEqual(stale.chats, before.chats);
	assert.notDeepEqual(stale.chats, edited.chats);
	const changed = run(back, "change-original", upstream);
	assert.deepEqual(run(back, "check-original", upstream).chats, changed.chats);
	const returned = run(copy("returned", back), "restart-card");
	assert.equal(returned.migration, "skipped_target_exists");
	assert.deepEqual(returned.chats, edited.chats);
	assert.notDeepEqual(returned.chats, changed.chats);

	const fresh = path.join(root, "fresh");
	assert.equal(run(fresh, "fresh").chats.length, 1);
	assert.deepEqual(run(copy("empty", fresh), "empty", upstream).chats, []);
});
