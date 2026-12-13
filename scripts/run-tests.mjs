#!/usr/bin/env node
/**
 * Cross-platform test runner (Windows/macOS/Linux).
 * Sets NODE_ENV=test portably and passes relative test file paths so Windows
 * never trips over POSIX env syntax or the 32 KiB command-line limit.
 */
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";

const args = process.argv.slice(2);
const testFiles =
	args.length > 0
		? args
		: fs
				.readdirSync("tests")
				.filter((name) => name.endsWith(".test.ts") || name.endsWith(".test.tsx"))
				.sort()
				.map((name) => path.join("tests", name));

const env = { ...process.env, NODE_ENV: "test" };
let fixtureRoot;
let status = 1;
try {
	if (process.platform !== "win32" && !env.LH_SIGTERM_STANDALONE_DIR &&
		testFiles.some((file) => path.basename(file) === "m0-08-standalone-sigterm.test.ts")) {
		// T7 rebuilds .next during the full suite. Give the real SIGTERM tests a
		// fresh, curated bundle that no other test can overwrite.
		fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lh-sigterm-bundle-"));
		const buildEnv = {
			...env,
			LH_DATA_DIR: path.join(fixtureRoot, "build-profile"),
			LH_AUTH_FILE: path.join(fixtureRoot, "auth.json"),
		};
		fs.writeFileSync(buildEnv.LH_AUTH_FILE, "{}\n");
		for (const [command, buildArgs] of [["npm", ["run", "build"]], [process.execPath, ["scripts/build-server.mjs"]]]) {
			const build = spawnSync(command, buildArgs, { stdio: "inherit", env: buildEnv });
			if (build.error) throw build.error;
			if (build.status !== 0) throw new Error(`SIGTERM fixture build failed: ${command} (${build.status ?? build.signal})`);
		}
		env.LH_SIGTERM_STANDALONE_DIR = path.join(fixtureRoot, ".next", "standalone");
		// Preserve Next's relative external-package symlinks; otherwise cpSync rewrites them
		// back into the repo checkout, which breaks when concurrent tests rebuild .next.
		fs.cpSync(".next/standalone", env.LH_SIGTERM_STANDALONE_DIR, { recursive: true, verbatimSymlinks: true });
	}
	const result = spawnSync(
		process.execPath,
		["--import", "tsx", "--test", "--test-concurrency=4", ...testFiles],
		{ stdio: "inherit", env },
	);

	if (result.error) console.error(result.error);
	if (result.signal) console.error(`Test runner stopped by ${result.signal}.`);
	status = result.status ?? 1;
} catch (error) {
	console.error(error);
} finally {
	if (fixtureRoot) fs.rmSync(fixtureRoot, { recursive: true, force: true });
}
process.exit(status);
