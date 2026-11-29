#!/usr/bin/env node
/**
 * Cross-platform test runner (Windows/macOS/Linux).
 * Sets NODE_ENV=test portably and passes relative test file paths so Windows
 * never trips over POSIX env syntax or the 32 KiB command-line limit.
 */
import fs from "node:fs";
import path from "node:path";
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

const result = spawnSync(
	process.execPath,
	["--import", "tsx", "--test", "--test-concurrency=4", ...testFiles],
	{
		stdio: "inherit",
		env: { ...process.env, NODE_ENV: "test" },
	},
);

if (result.error) console.error(result.error);
if (result.signal) console.error(`Test runner stopped by ${result.signal}.`);
process.exit(result.status ?? 1);
