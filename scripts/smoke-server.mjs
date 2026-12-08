/**
 * smoke-server.mjs — boot the packaged standalone server and prove it serves.
 *
 * The payload gate that pays for itself (2026-10-08): `next build` success
 * and a completed electron-builder run say NOTHING about whether the
 * packaged server actually starts. On its first day this smoke caught two
 * real defects nothing else saw: (1) a trace-exclude regression that
 * stripped the pi engine packages to bare package.jsons — the server
 * answered 500 on every route with ERR_MODULE_NOT_FOUND; (2) before that,
 * the dev auth.json (BYOK keys) shipping inside the bundle. It runs
 * between build-server.mjs and electron-builder so a broken payload fails
 * in seconds, not after a full packaging pass.
 *
 * What it does: spawns .next/standalone/server.js exactly the way the
 * Electron shell does (electron/main.cjs) — with --electron it uses
 * Electron's bundled Node via ELECTRON_RUN_AS_NODE, otherwise host Node —
 * 127.0.0.1 on a kernel-assigned
 * free port, NODE_ENV=production, a THROWAWAY LH_DATA_DIR and an EMPTY
 * LH_AUTH_FILE under os.tmpdir() (no real keys or data ever touch it) —
 * polls GET / until 200, then probes the GET-only API surface (graph /
 * models / settings — no side effects). Any non-200, an early server
 * exit, or a 30s boot timeout fails the gate and prints the server's own
 * log tail for diagnosis. The child is ALWAYS killed before exit — a
 * leaked server holds its port against the next run (learned the hard
 * way, same day).
 */
import { spawn, spawnSync } from "node:child_process";
import { probeEnv, verifyDemoRuntime } from "./smoke-demo-runtime.mjs";
import { verifyProviderRuntime } from "./smoke-provider-runtime.mjs";
import { createPluginSmokeFixture, verifyPluginServer } from "./smoke-plugin-runtime.mjs";
import { verifyCorePlugins } from "./smoke-core-plugins.mjs";
import { verifyCompressionRuntime } from "./smoke-compression-runtime.mjs";
import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as http from "node:http";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";

const ROOT = path.resolve(import.meta.dirname, "..");
const SOURCE_STANDALONE = path.join(ROOT, ".next", "standalone");
const ISOLATED_MODE = process.argv.includes("--isolated");
const BROWSER_MODE = process.argv.includes("--browser");
let isolatedRoot;
const ELECTRON_MODE = process.argv.includes("--electron");
const RUNTIME = ELECTRON_MODE ? createRequire(import.meta.url)("electron") : process.execPath;

const POLL_MS = 500;
const configuredBootTimeout = Number(process.env.LH_TEST_BOOT_TIMEOUT_MS);
const BOOT_TIMEOUT_MS = Number.isFinite(configuredBootTimeout) && configuredBootTimeout > 0
	? configuredBootTimeout
	: 30_000;
/** Consistent with performGracefulProfileShutdown (15 s drain in src/server/profile-bootstrap.ts). */
const GRACEFUL_SHUTDOWN_TIMEOUT_MS = 15_000;
/** GET-only probes — the routes that exercised today's failure class. */
const PROBES = ["/api/graph", "/api/models", "/api/settings", "/api/plugins"];

/**
 * Verify that the target Node/Electron runtime supports `node:sqlite` plus FTS5
 * (`unicode61 remove_diacritics 2`, `trigram`, and weighted `bm25()`).
 */
export function verifySqliteFts5Runtime(runtime, options = {}) {
	const electronMode = Boolean(options.electronMode);
	const probeScript = `
		const { DatabaseSync } = require("node:sqlite");
		const db = new DatabaseSync(":memory:");
		try {
			db.exec("CREATE VIRTUAL TABLE t_uni USING fts5(title, body, tokenize='unicode61 remove_diacritics 2');");
			db.exec("CREATE VIRTUAL TABLE t_tri USING fts5(body, tokenize='trigram');");
			db.prepare("INSERT INTO t_uni (title, body) VALUES (?, ?)").run("Übung Oxidationszahlen", "Redoxreaktion und Elektronenübergang");
			db.prepare("INSERT INTO t_tri (body) VALUES (?)").run("Redoxreaktion mit Oxidationszahlen");
			const uniRow = db.prepare("SELECT title, bm25(t_uni, 3.0, 1.0) AS score FROM t_uni WHERE t_uni MATCH ?").get("ubung");
			if (!uniRow || typeof uniRow.score !== "number" || !Number.isFinite(uniRow.score)) {
				throw new Error("unicode61/bm25 probe failed");
			}
			const triRow = db.prepare("SELECT body FROM t_tri WHERE t_tri MATCH ?").get("oxidation");
			if (!triRow) {
				throw new Error("trigram probe failed");
			}
		} finally {
			db.close();
		}
		console.log("SQLITE_FTS5_OK");
	`;
	const env = { ...process.env };
	if (electronMode) env.ELECTRON_RUN_AS_NODE = "1";
	else delete env.ELECTRON_RUN_AS_NODE;
	const res = spawnSync(runtime, ["-e", probeScript], {
		env,
		encoding: "utf8",
		timeout: 15_000,
	});
	if (res.error) {
		throw new Error(`node:sqlite + FTS5 probe failed to spawn: ${res.error.message}`);
	}
	if (res.status !== 0 || !String(res.stdout).includes("SQLITE_FTS5_OK")) {
		throw new Error(
			`node:sqlite + FTS5 probe failed (status=${res.status}): ${String(res.stderr || res.stdout).trim()}`,
		);
	}
	console.log(`[smoke-server] node:sqlite + FTS5 (unicode61, trigram, bm25) ok (${electronMode ? "Electron bundled Node" : "host Node"})`);
}

/**
 * Verify that the curated standalone bundle declares SQLite storage capability metadata.
 */
export function verifyBundleStorageMeta(standaloneDir) {
	const metaPath = path.join(standaloneDir, "lh-bundle-meta.json");
	if (!fs.existsSync(metaPath)) {
		throw new Error(`standalone bundle metadata missing: ${metaPath} — run scripts/build-server.mjs`);
	}
	let meta;
	try {
		meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
	} catch (err) {
		throw new Error(`standalone bundle metadata is not valid JSON (${metaPath}): ${err instanceof Error ? err.message : String(err)}`);
	}
	if (
		!meta ||
		typeof meta !== "object" ||
		meta.storageEngine !== "sqlite" ||
		!Number.isInteger(meta.dbSchemaVersion) ||
		meta.dbSchemaVersion < 1
	) {
		throw new Error(`standalone bundle metadata invalid (${metaPath}): ${JSON.stringify(meta)}`);
	}
	console.log(`[smoke-server] bundle metadata ok: storageEngine=${meta.storageEngine}, dbSchemaVersion=${meta.dbSchemaVersion}`);
	return meta;
}

/** A free TCP port (listen(0) → the kernel assigns one) — mirrors main.cjs. */
function freePort() {
	return new Promise((resolve, reject) => {
		const srv = net.createServer();
		srv.listen(0, "127.0.0.1", () => {
			const { port } = srv.address();
			srv.close(() => resolve(port));
		});
		srv.on("error", reject);
	});
}

/** One GET; resolves the status code (0 = connection refused/failed). */
function get(url) {
	return new Promise((resolve) => {
		const req = http.get(url, (res) => {
			res.resume();
			resolve(res.statusCode ?? 0);
		});
		req.on("error", () => resolve(0));
		req.setTimeout(5000, () => {
			req.destroy();
			resolve(0);
		});
	});
}

/** One GET; resolves status + parsed JSON body when available. */
function getJson(url) {
	return new Promise((resolve) => {
		const req = http.get(url, (res) => {
			const chunks = [];
			res.on("data", (chunk) => chunks.push(chunk));
			res.on("end", () => {
				const text = Buffer.concat(chunks).toString("utf8");
				let body = null;
				try {
					body = JSON.parse(text);
				} catch {
					/* non-JSON body */
				}
				resolve({ status: res.statusCode ?? 0, body, text });
			});
		});
		req.on("error", () => resolve({ status: 0, body: null, text: "" }));
		req.setTimeout(5000, () => {
			req.destroy();
			resolve({ status: 0, body: null, text: "" });
		});
	});
}

async function main() {
	if (!fs.existsSync(path.join(SOURCE_STANDALONE, "server.js"))) {
		console.error("[smoke-server] .next/standalone/server.js missing — run next build first.");
		process.exit(1);
	}
	// Optional source-free proof: run a copy outside the checkout, so missing
	// dependencies cannot resolve upward into development node_modules.
	if (ISOLATED_MODE) {
		isolatedRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lh-isolated-server-"));
		// Preserve Next's relative external-package links. cpSync otherwise
		// rewrites them to absolute links back into the original checkout.
		fs.cpSync(SOURCE_STANDALONE, path.join(isolatedRoot, "standalone"), { recursive: true, verbatimSymlinks: true });
	}
	const standalone = isolatedRoot ? path.join(isolatedRoot, "standalone") : SOURCE_STANDALONE;
	const server = path.join(standalone, "server.js");
	verifyBundleStorageMeta(standalone);
	verifySqliteFts5Runtime(RUNTIME, { electronMode: ELECTRON_MODE });
	// HTTP boot alone never imports the dynamically loaded demo engine.
	// Fail before packaging if its standalone dependency graph is incomplete.
	verifyDemoRuntime(standalone, RUNTIME);
	// /api/models only reads catalogs; initialize the real lazy SDK offline too.
	verifyProviderRuntime(standalone, RUNTIME);
	// A plain GET without Accept-Encoding never exercises gzip backpressure.
	verifyCompressionRuntime(standalone, RUNTIME);
	const port = await freePort();
	const url = `http://127.0.0.1:${port}`;
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "lh-smoke-"));
	const dataDir = path.join(home, "data");
	const authFile = path.join(home, "auth.json");
	fs.writeFileSync(authFile, "{}\n", "utf-8");
	createPluginSmokeFixture(home);
	const imports = [];
	if (ISOLATED_MODE) {
		// Reject absolute import escapes as well as incidental upward resolution.
		const guard = path.join(home, "payload-import-guard.mjs");
		fs.writeFileSync(guard, `import {registerHooks} from 'node:module'; import {realpathSync} from 'node:fs'; import path from 'node:path'; import {fileURLToPath} from 'node:url';
const roots = ${JSON.stringify([standalone, path.join(home, "data", "plugins")])}.map(p=>realpathSync(p));
registerHooks({resolve(specifier,context,next){ const result=next(specifier,context); if(result.url.startsWith('file:')) { const file=realpathSync(fileURLToPath(result.url)); if(!roots.some(root=>file===root || file.startsWith(root+path.sep))) throw new Error('Import escaped standalone/plugin payload: '+file); } return result; }});`);
		imports.push("--import", pathToFileURL(guard).href);
	}

	const tail = []; // rolling log tail for failure diagnosis
	let tailBytes = 0;
	const keep = (buf) => {
		for (const line of buf.toString().split("\n")) {
			tail.push(line);
			tailBytes += line.length + 1;
		}
		while (tailBytes > 16_000 && tail.length > 2) {
			tailBytes -= tail[0].length + 1;
			tail.shift();
		}
	};
	const dumpTail = () => {
		console.error("--- server log tail " + "-".repeat(20));
		for (const line of tail.slice(-40)) if (line.trim()) console.error(`    ${line}`);
	};

	console.log(`[smoke-server] runtime: ${ELECTRON_MODE ? "Electron bundled Node" : "host Node"}`);
	const child = spawn(RUNTIME, [...imports, server], {
		cwd: standalone,
		env: {
			...probeEnv(process.env, home),
			...(ELECTRON_MODE ? { ELECTRON_RUN_AS_NODE: "1" } : {}),
			NODE_ENV: "production",
			PORT: String(port),
			HOSTNAME: "127.0.0.1",
			LH_DATA_DIR: dataDir,
			LH_AUTH_FILE: authFile,
		},
		stdio: ["ignore", "pipe", "pipe"],
	});
	let exited = false;
	let exitCode = null;
	let exitSignal = null;
	let forcedKill = false;
	child.stdout.on("data", keep);
	child.stderr.on("data", keep);
	child.on("exit", (code, signal) => {
		exited = true;
		exitCode = code;
		exitSignal = signal;
	});

	const kill = () =>
		new Promise((resolve) => {
			if (exited) return resolve({ cleanExit: !forcedKill && exitCode === 0, code: exitCode, signal: exitSignal });
			const timer = setTimeout(() => {
				if (!exited) {
					forcedKill = true;
					try {
						child.kill("SIGKILL");
					} catch {
						/* already gone */
					}
				}
			}, GRACEFUL_SHUTDOWN_TIMEOUT_MS);
			timer.unref?.();
			child.once("exit", (code, signal) => {
				clearTimeout(timer);
				resolve({ cleanExit: !forcedKill && code === 0, code, signal });
			});
			try {
				child.kill("SIGTERM");
			} catch {
				clearTimeout(timer);
				resolve({ cleanExit: !forcedKill && exitCode === 0, code: exitCode, signal: exitSignal });
			}
		});

	let failed = null;
	try {
		// 1) Boot: poll GET / until 200 (or timeout / early exit).
		let boot = 0;
		const deadline = Date.now() + BOOT_TIMEOUT_MS;
		while (Date.now() < deadline) {
			if (exited) throw new Error(`server exited before answering on ${url}`);
			boot = await get(url);
			if (boot === 200) break;
			await new Promise((r) => setTimeout(r, POLL_MS));
		}
		if (boot !== 200) throw new Error(`server never answered 200 on ${url} (last status: ${boot})`);
		console.log(`[smoke-server] boot ok: GET / → 200 (${url})`);

		// 1b) SQLite readiness & health gate: /api/health must report 200 { ok: true }
		//     and learnharness.db must be initialized in the isolated LH_DATA_DIR.
		const health = await getJson(url + "/api/health");
		if (health.status !== 200 || health.body?.ok !== true) {
			throw new Error(`GET /api/health → ${health.status} ${health.text.trim()} (expected 200 {"ok":true})`);
		}
		console.log("[smoke-server] GET /api/health → 200 {\"ok\":true}");
		const dbPath = path.join(dataDir, "learnharness.db");
		if (!fs.existsSync(dbPath)) {
			throw new Error(`expected SQLite database at ${dbPath} after healthy boot`);
		}
		console.log("[smoke-server] SQLite DB ready: learnharness.db");

		// 2) API surface: every probe must be 200.
		for (const route of PROBES) {
			const status = await get(url + route);
			if (status !== 200) throw new Error(`GET ${route} → ${status} (expected 200)`);
			console.log(`[smoke-server] GET ${route} → 200`);
		}
		await verifyCorePlugins({ root: ROOT, standalone, dataDirectory: dataDir, url });
		await verifyPluginServer(url, home);
		if (BROWSER_MODE) {
			const { verifyPluginBrowser } = await import("./smoke-plugin-browser.mjs");
			const evidenceDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-plugin-browser-evidence-"));
			console.log("[smoke-server] browser evidence:", evidenceDirectory);
			await verifyPluginBrowser(url, { scratchDirectory: evidenceDirectory });
		}

		// 3) Graceful shutdown check (POSIX supports catchable SIGTERM; Windows terminates immediately).
		const shutdown = await kill();
		if (process.platform !== "win32") {
			if (!shutdown.cleanExit) {
				throw new Error(`graceful SIGTERM shutdown failed (code=${shutdown.code}, signal=${shutdown.signal}, forcedKill=${forcedKill})`);
			}
			const lockPath = path.join(dataDir, ".profile.lock");
			if (fs.existsSync(lockPath)) {
				throw new Error(`stale .profile.lock remained after graceful SIGTERM shutdown: ${lockPath}`);
			}
			console.log("[smoke-server] graceful SIGTERM shutdown ok (.profile.lock released)");
		}
	} catch (err) {
		failed = err;
	} finally {
		await kill();
		try {
			fs.rmSync(home, { recursive: true, force: true });
		} catch {
			/* best effort — it's under os.tmpdir() */
		}
	}

	if (failed) {
		console.error(`[smoke-server] FAIL: ${failed.message}`);
		dumpTail();
		throw failed;
	}
	console.log(`[smoke-server] smoke passed — the packaged server boots and serves${ISOLATED_MODE ? " outside the source checkout" : ""}${BROWSER_MODE ? ", including live plugin UI" : ""}.`);
}

const invokedAsCli = process.argv[1] != null && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (invokedAsCli) {
	main().catch((err) => {
		console.error(`[smoke-server] FAIL: ${err.message}`);
		process.exitCode = 1;
	}).finally(() => {
		if (isolatedRoot) fs.rmSync(isolatedRoot, { recursive: true, force: true });
	});
}
