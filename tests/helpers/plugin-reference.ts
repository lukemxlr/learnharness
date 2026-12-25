import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const sha = "0f4252e283bce5b37b1f91fe8e6f505287e307d5";
const plugins = ["coding-questions", "drawing-pad", "rich-code-blocks", "session-notes"];
const fork = path.resolve(import.meta.dirname, "../..");

// Git status does not cover ignored build outputs. Both independent A3
// and W1 builds produced this same digest over the executable files.
function verifyBundles(directory: string) {
	const hash = createHash("sha256");
	const files = fs.readdirSync(directory, { recursive: true, encoding: "utf8" })
		.map(file => file.split(path.sep).join("/")).sort();
	for (const file of files) {
		const full = path.join(directory, file);
		assert.ok(!fs.lstatSync(full).isSymbolicLink(), file);
		if (/\.(c?js|mjs)$/.test(file)) {
			hash.update(file + "\0").update(createHash("sha256").update(fs.readFileSync(full)).digest());
		}
	}
	assert.equal(hash.digest("hex"), "17e9606b000f0daafe90f7687a8e5dcf798ae0c91daf006ea6056b33410f7b42", "Unexpected v0.9.3 plugin build");
}

function compareTypes(ref: string, home: string) {
	const compiler = createRequire(import.meta.url).resolve("typescript/bin/tsc");
	for (const root of [ref, fork]) {
		const version = JSON.parse(fs.readFileSync(path.join(root, "node_modules/typescript/package.json"), "utf8")).version;
		assert.equal(version, "5.9.3", "Recheck the diagnostic baseline before changing compiler versions");
	}
	fs.symlinkSync(path.join(ref, "node_modules"), path.join(home, "node_modules"), "junction");
	for (const source of [ref, fork]) {
		const sdk = path.join(home, source === ref ? "original" : "fork");
		execFileSync(process.execPath, ["scripts/build-plugin-types.mjs", sdk], { cwd: source, timeout: 240_000 });
		assert.ok(fs.existsSync(path.join(sdk, "index.d.ts")));
		const config = path.join(home, "tsconfig.json");
		fs.writeFileSync(config, JSON.stringify({
			extends: path.join(ref, "plugins/coding-questions/tsconfig.json"),
			compilerOptions: {
				customConditions: ["browser"], skipLibCheck: true,
				paths: { "learnharness-plugin-api": [path.join(sdk, "index.d.ts")] },
			},
			include: [],
			files: plugins.flatMap(id => {
				const src = path.join(ref, "plugins", id, "src");
				const files = fs.readdirSync(src, { recursive: true, encoding: "utf8" }).filter(file => file.endsWith(".ts"));
				assert.ok(files.includes("main.ts"), id);
				return files.map(file => path.join(src, file));
			}),
		}));
		const result = spawnSync(process.execPath, [compiler, "-p", config, "--pretty", "false"], {
			cwd: ref, encoding: "utf8", timeout: 180_000,
		});
		assert.ifError(result.error);
		const errors = result.stdout.replaceAll("\\", "/").split(/\r?\n/).filter(line => /error TS\d+/.test(line)).sort();
		assert.equal(result.status, errors.length ? 2 : 0, result.stderr + result.stdout);
		assert.deepEqual(errors, [], result.stdout);
	}
}

export function referenceTest(phase: "types" | "frontend" | "host") {
	const checkout = process.env.LH_P1_UPSTREAM;
	test("P1 original v0.9.3 " + phase, { skip: checkout ? false : "UNVERIFIED: set LH_P1_UPSTREAM to the prepared reference" }, t => {
		assert.ok(checkout);
		const ref = fs.realpathSync(checkout);
		const git = (...args: string[]) => execFileSync("git", args, { cwd: ref, encoding: "utf8" }).trim();
		assert.equal(git("rev-parse", "HEAD"), sha);
		assert.equal(git("status", "--porcelain", "--untracked-files=normal"), "", "Use a clean checkout");
		t.diagnostic("LearnHarness v0.9.3 @ " + sha);
		const home = fs.mkdtempSync(path.join(os.tmpdir(), "lh-p1-"));
		t.after(() => fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 }));
		if (phase === "types") return compareTypes(ref, home);

		const data = path.join(home, "data");
		fs.cpSync(path.join(fork, "tests/fixtures/upstream-v0.9.3"), data, { recursive: true });
		for (const id of [...plugins, "flashcards"]) {
			const source = path.join(ref, "core-plugins", id);
			assert.deepEqual(fs.readFileSync(path.join(source, "manifest.json")), fs.readFileSync(path.join(ref, "plugins", id, "manifest.json")));
			fs.cpSync(source, path.join(home, "core-plugins", id), { recursive: true });
		}
		verifyBundles(path.join(home, "core-plugins"));
		for (const step of ["save", "disable", "reactivate"]) {
			execFileSync(process.execPath, ["--import", "tsx", "tests/helpers/plugin-runtime.mjs", phase, step], {
				cwd: fork, timeout: 120_000, stdio: "inherit",
				env: { ...process.env, LH_IGNORE_ENV_KEYS: "1", LH_DATA_DIR: data, LH_AUTH_FILE: path.join(home, "auth.json") },
			});
		}
	});
}
