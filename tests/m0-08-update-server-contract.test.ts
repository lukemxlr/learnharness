import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const SCRIPT_PATH = path.join(REPO_ROOT, "scripts", "update-server.sh");
const IS_LINUX = process.platform === "linux";

interface HealthStep {
	status: number;
	body: Record<string, unknown> | string;
}

interface MockSystemctlConfig {
	active: boolean;
	mainPid?: number;
	mainPidValue?: string;
	mainPidExitCode?: number;
	isActiveExitCode?: number;
	showProperties?: string;
	showExitCode?: number;
	stopExitCode?: number;
	failStopOnCall?: number;
	stopLeavesActive?: boolean;
	stopLeavesLivePid?: boolean;
	startExitCode?: number;
	failStartOnCall?: number;
	onStartCreateMarker?: string;
	onStartSetDbUserVersion?: number;
	onStartRemovePrevDir?: boolean;
	onStopCreateMarker?: string;
	onStopCreateMarkerUserVersion?: number;
	onStopCreateBrokenDbSymlink?: boolean;
	onStopRemoveDataDir?: boolean;
}

interface MockSystemdRunConfig {
	probeEnv?: string[];
	managerEnv?: string[];
	failGlobProps?: boolean;
	exitCode?: number;
	stderr?: string;
}

interface MockCurlConfig {
	tarballPath: string;
	sha256?: string;
	healthSteps: HealthStep[];
	downloadDelayMs?: number;
	downloadGateFile?: string;
	downloadReadyFile?: string;
}

interface HarnessOptions {
	currentBundle?: {
		version: string;
		meta?: Record<string, unknown> | string | null;
	};
	targetBundle: {
		version: string;
		meta?: Record<string, unknown> | string | null;
	};
	systemctl?: Partial<MockSystemctlConfig>;
	systemdRun?: Partial<MockSystemdRunConfig>;
	curl?: Partial<MockCurlConfig>;
	envFileContent?: string;
	createEnvFile?: boolean;
	dataDir?: string;
}

interface Harness {
	rootDir: string;
	installRoot: string;
	standaloneDir: string;
	prevDir: string;
	stageDir: string;
	dataDir: string;
	envFile: string;
	binDir: string;
	systemctlLog: string;
	systemdRunLog: string;
	curlLog: string;
	stateFile: string;
	tarballPath: string;
	run: (args?: string[], extraEnv?: Record<string, string | undefined>) => {
		status: number | null;
		stdout: string;
		stderr: string;
		combined: string;
	};
	spawnAsync: (args?: string[], extraEnv?: Record<string, string | undefined>) => {
		child: ReturnType<typeof spawn>;
		done: Promise<{ status: number | null; stdout: string; stderr: string; combined: string }>;
	};
	readSystemctlLog: () => string[];
	readSystemdRunLog: () => string[];
	readCurlLog: () => string[];
	cleanup: () => void;
}

function writeExecutable(filePath: string, content: string): void {
	fs.writeFileSync(filePath, content.replace(/\r\n/g, "\n"), { mode: 0o755 });
}

function createBundleDir(
	dir: string,
	spec: { version: string; meta?: Record<string, unknown> | string | null },
): void {
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(path.join(dir, "server.js"), `// standalone ${spec.version}\n`, "utf8");
	fs.writeFileSync(
		path.join(dir, "package.json"),
		JSON.stringify({ name: "learnharness", version: spec.version }, null, 2),
		"utf8",
	);
	if (spec.meta !== undefined && spec.meta !== null) {
		const raw = typeof spec.meta === "string" ? spec.meta : JSON.stringify(spec.meta, null, 2);
		fs.writeFileSync(path.join(dir, "lh-bundle-meta.json"), raw, "utf8");
	}
}

function createTarballFromDir(sourceDir: string, tarballPath: string): void {
	const res = spawnSync("tar", ["-czf", tarballPath, "-C", sourceDir, "."], { encoding: "utf8" });
	assert.equal(res.status, 0, `tar failed: ${res.stderr}`);
}

function createSqliteDb(dbPath: string, userVersion: number, options?: { keepWalUncheckpointed?: boolean }): void {
	const db = new DatabaseSync(dbPath);
	try {
		if (options?.keepWalUncheckpointed) {
			db.exec("PRAGMA journal_mode = WAL;");
			db.exec("CREATE TABLE t (id INTEGER PRIMARY KEY);");
			db.exec(`PRAGMA user_version = ${userVersion};`);
			db.exec("INSERT INTO t (id) VALUES (1);");
			// Copy main + wal while connection is open so wal is guaranteed non-empty/uncheckpointed
			const walPath = `${dbPath}-wal`;
			assert.ok(fs.existsSync(walPath) && fs.statSync(walPath).size > 0, "Expected non-empty -wal file");
			const tmpDb = `${dbPath}.snap`;
			const tmpWal = `${dbPath}.snap-wal`;
			fs.copyFileSync(dbPath, tmpDb);
			fs.copyFileSync(walPath, tmpWal);
			db.close();
			fs.rmSync(`${dbPath}-wal`, { force: true });
			fs.rmSync(`${dbPath}-shm`, { force: true });
			fs.renameSync(tmpDb, dbPath);
			fs.renameSync(tmpWal, `${dbPath}-wal`);
			return;
		}
		db.exec(`PRAGMA user_version = ${userVersion};`);
	} finally {
		try {
			db.close();
		} catch {
			// already closed in WAL snapshot branch
		}
	}
}

function createHarness(opts: HarnessOptions): Harness {
	const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-update-contract-"));
	const installRoot = path.join(rootDir, "opt", "learnharness");
	const standaloneDir = path.join(installRoot, "standalone");
	const prevDir = path.join(installRoot, "standalone.prev");
	const stageDir = path.join(installRoot, "standalone.new");
	const dataDir = opts.dataDir ?? path.join(rootDir, "var", "lib", "learnharness", "data");
	const envDir = path.join(rootDir, "etc", "learnharness");
	const envFile = path.join(envDir, "learnharness.env");
	const binDir = path.join(rootDir, "mock-bin");
	const targetSrcDir = path.join(rootDir, "target-bundle");
	const tarballPath = path.join(rootDir, "target.tar.gz");
	const stateFile = path.join(rootDir, "systemctl-state.json");
	const systemdRunConfigFile = path.join(rootDir, "systemd-run-config.json");
	const curlConfigFile = path.join(rootDir, "curl-config.json");
	const curlCounterFile = path.join(rootDir, "curl-health-index.txt");
	const systemctlLog = path.join(rootDir, "systemctl.log");
	const systemdRunLog = path.join(rootDir, "systemd-run.log");
	const curlLog = path.join(rootDir, "curl.log");

	fs.mkdirSync(installRoot, { recursive: true });
	fs.mkdirSync(dataDir, { recursive: true });
	fs.mkdirSync(envDir, { recursive: true });
	fs.mkdirSync(binDir, { recursive: true });
	fs.writeFileSync(systemctlLog, "", "utf8");
	fs.writeFileSync(systemdRunLog, "", "utf8");
	fs.writeFileSync(curlLog, "", "utf8");
	fs.writeFileSync(curlCounterFile, "0", "utf8");

	if (opts.currentBundle) {
		createBundleDir(standaloneDir, opts.currentBundle);
	}
	createBundleDir(targetSrcDir, opts.targetBundle);
	createTarballFromDir(targetSrcDir, tarballPath);

	const envFileContent = opts.envFileContent ?? `PORT=3000\nLH_DATA_DIR=${dataDir}\n`;
	if (opts.createEnvFile !== false) {
		fs.writeFileSync(envFile, envFileContent, "utf8");
	}

	const defaultProbeEnv = envFileContent
		.split(/\r?\n/)
		.filter((line) => line.includes("=") && !/^\s*[#;]/.test(line))
		.map((line) => {
			const eq = line.indexOf("=");
			const key = line.slice(0, eq).trim();
			let value = line.slice(eq + 1).trim();
			if ((value.startsWith("\"") && value.endsWith("\"")) || (value.startsWith("'") && value.endsWith("'"))) {
				value = value.slice(1, -1);
			}
			if (!value.startsWith("\"") && !value.startsWith("'")) {
				value = value.replace(/\\(.)/g, "$1");
			}
			return `${key}=${value}`;
		});
	const systemdRunConfig: MockSystemdRunConfig = {
		probeEnv: opts.createEnvFile === false ? undefined : defaultProbeEnv,
		...opts.systemdRun,
	};
	fs.writeFileSync(systemdRunConfigFile, JSON.stringify(systemdRunConfig, null, 2), "utf8");

	const defaultShowProperties = [
		"Environment=",
		`EnvironmentFiles=${envFile} (ignore_errors=no)`,
		"UnsetEnvironment=",
		"ActiveState=inactive",
		"MainPID=0",
	].join("\n");

	const systemctlState: MockSystemctlConfig = {
		active: true,
		mainPid: 0,
		showProperties: defaultShowProperties,
		showExitCode: 0,
		stopExitCode: 0,
		stopLeavesActive: false,
		stopLeavesLivePid: false,
		startExitCode: 0,
		...opts.systemctl,
	};
	if (systemctlState.showProperties && !/^ActiveState=/m.test(systemctlState.showProperties)) {
		systemctlState.showProperties += "\nActiveState=inactive\nMainPID=0";
	}
	fs.writeFileSync(stateFile, JSON.stringify(systemctlState, null, 2), "utf8");

	const curlConfig: MockCurlConfig = {
		tarballPath,
		healthSteps: [{ status: 200, body: { ok: true } }],
		...opts.curl,
	};
	fs.writeFileSync(curlConfigFile, JSON.stringify(curlConfig, null, 2), "utf8");

	// Mock `id` -> always root for `-u`
	writeExecutable(
		path.join(binDir, "id"),
		`#!/usr/bin/env bash
if [ "\${1:-}" = "-u" ]; then
  echo 0
  exit 0
fi
exec /usr/bin/id "$@"
`,
	);

	// Mock `chown` -> no-op
	writeExecutable(
		path.join(binDir, "chown"),
		`#!/usr/bin/env bash
exit 0
`,
	);

	// Mock `systemd-run` -> emits the configured effective EnvironmentFile values.
	// The real resolver must use systemd itself (not a second parser) for these files.
	writeExecutable(
		path.join(binDir, "systemd-run"),
		`#!/usr/bin/env node
const fs = require("node:fs");
const config = JSON.parse(fs.readFileSync(${JSON.stringify(systemdRunConfigFile)}, "utf8"));
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(systemdRunLog)}, args.join(" ") + "\\n");
if (config.stderr) process.stderr.write(config.stderr);
if (config.exitCode) process.exit(config.exitCode);
if (config.failGlobProps && args.some((arg) => arg.startsWith("--property=EnvironmentFile=") && arg.includes("*"))) {
  process.stderr.write("simulated glob resolution failure\\n");
  process.exit(1);
}
let env = config.probeEnv;
if (!env) {
  const values = new Map();
  const applyAssignments = (spec) => {
    for (const token of spec.split(/\\s+/)) {
      const eq = token.indexOf("=");
      if (eq > 0) values.set(token.slice(0, eq), token.slice(eq + 1));
    }
  };
  for (const entry of config.managerEnv || []) {
    const eq = entry.indexOf("=");
    if (eq > 0) values.set(entry.slice(0, eq), entry.slice(eq + 1));
  }
  for (const arg of args) {
    if (arg.startsWith("--property=Environment=")) {
      applyAssignments(arg.slice("--property=Environment=".length));
      continue;
    }
    if (arg.startsWith("--property=UnsetEnvironment=")) {
      const spec = arg.slice("--property=UnsetEnvironment=".length);
      for (const token of spec.split(/\\s+/)) {
        const eq = token.indexOf("=");
        if (eq > 0) {
          const key = token.slice(0, eq);
          if (values.get(key) === token.slice(eq + 1)) values.delete(key);
        } else if (token) {
          values.delete(token);
        }
      }
      continue;
    }
    const prefix = "--property=EnvironmentFile=";
    if (!arg.startsWith(prefix)) continue;
    let file = arg.slice(prefix.length);
    if (file.startsWith("-")) file = file.slice(1);
    file = file.replace(/\\\\(.)/g, "$1");
    if (!fs.existsSync(file)) continue;
    for (const line of fs.readFileSync(file, "utf8").split(/\\r?\\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith(";")) continue;
      const eq = trimmed.indexOf("=");
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      let value = trimmed.slice(eq + 1).trim();
      let quoted = false;
      if ((value.startsWith("\\\"") && value.endsWith("\\\"")) || (value.startsWith("'") && value.endsWith("'"))) {
        quoted = true;
        value = value.slice(1, -1);
      }
      if (!quoted) value = value.replace(/\\\\(.)/g, "$1");
      values.set(key, value);
    }
  }
  env = [...values].map(([key, value]) => key + "=" + value);
}
process.stdout.write(env.map((entry) => entry + "\\0").join(""));
process.exit(0);
`,
	);

	// Mock `systemctl` -> Node-backed stateful simulator
	writeExecutable(
		path.join(binDir, "systemctl"),
		`#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

const stateFile = ${JSON.stringify(stateFile)};
const logFile = ${JSON.stringify(systemctlLog)};
const dataDir = ${JSON.stringify(dataDir)};
const prevDir = ${JSON.stringify(prevDir)};
const probeConfig = JSON.parse(fs.readFileSync(${JSON.stringify(systemdRunConfigFile)}, "utf8"));
const args = process.argv.slice(2);
fs.appendFileSync(logFile, args.join(" ") + "\\n");

const state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
state._stopCalls = state._stopCalls || 0;
state._startCalls = state._startCalls || 0;

if (args[0] === "show") {
  if (args.includes("MainPID")) {
    if (state.mainPidExitCode) process.exit(state.mainPidExitCode);
    const pid = state.mainPidValue !== undefined
      ? state.mainPidValue
      : String(state.active || state.stopLeavesLivePid ? (state.mainPid || 0) : 0);
    process.stdout.write(pid + "\\n");
    process.exit(0);
  }
  if (state.showExitCode && state.showExitCode !== 0) {
    process.exit(state.showExitCode);
  }
  if (state.showProperties) {
    process.stdout.write(state.showProperties + "\\n");
  }
  process.exit(0);
}

if (args[0] === "is-active") {
  process.exit(state.isActiveExitCode !== undefined ? state.isActiveExitCode : (state.active ? 0 : 3));
}

if (args[0] === "stop") {
  state._stopCalls += 1;
  if (state.onStopRemoveDataDir) {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
  if (state.onStopCreateBrokenDbSymlink) {
    const linkPath = path.join(dataDir, "learnharness.db");
    try { fs.rmSync(linkPath, { force: true }); } catch {}
    fs.symlinkSync(path.join(dataDir, "missing-b2-target.db"), linkPath);
  } else if (state.onStopCreateMarker) {
    const markerPath = path.join(dataDir, state.onStopCreateMarker);
    fs.mkdirSync(path.dirname(markerPath), { recursive: true });
    if (state.onStopCreateMarker === "learnharness.db") {
      const db = new DatabaseSync(markerPath);
      const publishedVersion = Number(state.onStopCreateMarkerUserVersion);
      db.exec("PRAGMA user_version = " + (Number.isInteger(publishedVersion) && publishedVersion >= 0 ? publishedVersion : 1) + ";");
      db.close();
    } else {
      fs.writeFileSync(markerPath, "marker\\n", "utf8");
    }
  }
  const shouldFailStop = state.failStopOnCall && state._stopCalls === state.failStopOnCall;
  if (shouldFailStop) {
    state.active = true;
    fs.writeFileSync(stateFile, JSON.stringify(state, null, 2));
    process.exit(1);
  }
  if (!state.stopLeavesActive) {
    state.active = false;
  }
  fs.writeFileSync(stateFile, JSON.stringify(state, null, 2));
  process.exit(state.stopExitCode || 0);
}

if (args[0] === "start" && args[1] && args[1].startsWith("lh-env-probe-")) {
  const unitFile = path.join("/run/systemd/system", args[1] + ".service");
  const unitText = fs.readFileSync(unitFile, "utf8");
  const outMatch = unitText.match(/^StandardOutput=file:(.+)$/m);
  if (!outMatch) {
    process.stderr.write("probe unit missing StandardOutput\\n");
    process.exit(1);
  }
  fs.writeFileSync(outMatch[1].trim(), (probeConfig.probeEnv || []).map((entry) => entry + "\\0").join(""));
  fs.appendFileSync(${JSON.stringify(systemdRunLog)}, "PROBE-UNIT\\n" + unitText + "\\n");
  state.active = false;
  fs.writeFileSync(stateFile, JSON.stringify(state, null, 2));
  process.exit(0);
}

if (args[0] === "start") {
  state._startCalls += 1;
  const shouldFailStart = (state.startExitCode && state.startExitCode !== 0) ||
    (state.failStartOnCall && state._startCalls === state.failStartOnCall);
  if (shouldFailStart) {
    state.active = false;
    fs.writeFileSync(stateFile, JSON.stringify(state, null, 2));
    process.exit(state.startExitCode || 1);
  }
  state.active = true;
  if (state.onStartRemovePrevDir) {
    fs.rmSync(prevDir, { recursive: true, force: true });
  }
  if (state.onStartCreateMarker) {
    const markerPath = path.join(dataDir, state.onStartCreateMarker);
    fs.mkdirSync(path.dirname(markerPath), { recursive: true });
    if (state.onStartCreateMarker === "learnharness.db") {
      const db = new DatabaseSync(markerPath);
      db.exec("PRAGMA user_version = " + (state.onStartSetDbUserVersion || 1) + ";");
      db.close();
    } else {
      fs.writeFileSync(markerPath, "marker\\n", "utf8");
    }
  } else if (state.onStartSetDbUserVersion) {
    const db = new DatabaseSync(path.join(dataDir, "learnharness.db"));
    db.exec("PRAGMA user_version = " + state.onStartSetDbUserVersion + ";");
    db.close();
  }
  fs.writeFileSync(stateFile, JSON.stringify(state, null, 2));
  process.exit(0);
}

process.exit(0);
`,
	);

	// Mock `curl` -> handles tarball downloads, .sha256 sidecars, and /api/health polling
	writeExecutable(
		path.join(binDir, "curl"),
		`#!/usr/bin/env node
const fs = require("node:fs");
const config = JSON.parse(fs.readFileSync(${JSON.stringify(curlConfigFile)}, "utf8"));
const counterFile = ${JSON.stringify(curlCounterFile)};
const logFile = ${JSON.stringify(curlLog)};

const args = process.argv.slice(2);
let outFile = null;
let writeOut = null;
let url = "";
for (let i = 0; i < args.length; i++) {
  if (args[i] === "-o" && i + 1 < args.length) {
    outFile = args[++i];
  } else if (args[i] === "-w" && i + 1 < args.length) {
    writeOut = args[++i];
  } else if (args[i] === "-H" || args[i] === "--retry" || args[i] === "--max-time") {
    i++;
  } else if (!args[i].startsWith("-")) {
    url = args[i];
  }
}

fs.appendFileSync(logFile, url + "\\n");

if (url.endsWith(".sha256")) {
  if (!config.sha256) process.exit(22);
  if (outFile) fs.writeFileSync(outFile, config.sha256 + "  target.tar.gz\\n", "utf8");
  process.exit(0);
}

if (url.endsWith(".tar.gz")) {
  if (config.downloadReadyFile) {
    fs.writeFileSync(config.downloadReadyFile, String(process.pid), "utf8");
  }
  if (config.downloadGateFile) {
    const deadline = Date.now() + 10000;
    while (!fs.existsSync(config.downloadGateFile) && Date.now() < deadline) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
  if (config.downloadDelayMs) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, config.downloadDelayMs);
  }
  if (outFile) fs.copyFileSync(config.tarballPath, outFile);
  process.exit(0);
}

if (url.includes("/api/health")) {
  const idx = Number(fs.readFileSync(counterFile, "utf8").trim()) || 0;
  fs.writeFileSync(counterFile, String(idx + 1), "utf8");
  const steps = config.healthSteps && config.healthSteps.length > 0
    ? config.healthSteps
    : [{ status: 200, body: { ok: true } }];
  const step = steps[Math.min(idx, steps.length - 1)];
  const bodyStr = typeof step.body === "string" ? step.body : JSON.stringify(step.body);
  if (outFile) fs.writeFileSync(outFile, bodyStr, "utf8");
  else process.stdout.write(bodyStr);
  if (writeOut === "%{http_code}") {
    process.stdout.write(String(step.status));
    process.exit(0);
  }
  process.exit(step.status >= 200 && step.status < 300 ? 0 : 22);
}

process.exit(22);
`,
	);

	const baseEnv = (extraEnv?: Record<string, string | undefined>): NodeJS.ProcessEnv => {
		const env: NodeJS.ProcessEnv = {
			...process.env,
			PATH: `${binDir}:${process.env.PATH ?? "/usr/bin:/bin"}`,
			LH_INSTALL_ROOT: installRoot,
			LH_ENV_FILE: envFile,
			LH_SERVICE_NAME: "learnharness-test",
			LH_SERVICE_USER: "learnharness",
			LH_HEALTH_TIMEOUT_SECONDS: "5",
			LH_HEALTH_POLL_INTERVAL_SECONDS: "0.05",
			LH_STOP_TIMEOUT_SECONDS: "2",
		};
		delete env.LH_DATA_DIR;
		if (extraEnv) {
			for (const [k, v] of Object.entries(extraEnv)) {
				if (v === undefined) delete env[k];
				else env[k] = v;
			}
		}
		return env;
	};

	return {
		rootDir,
		installRoot,
		standaloneDir,
		prevDir,
		stageDir,
		dataDir,
		envFile,
		binDir,
		systemctlLog,
		systemdRunLog,
		curlLog,
		stateFile,
		tarballPath,
		run(args = [`v${opts.targetBundle.version}`], extraEnv) {
			const res = spawnSync("bash", [SCRIPT_PATH, ...args], {
				env: baseEnv(extraEnv),
				encoding: "utf8",
				timeout: 20_000,
			});
			const stdout = res.stdout ?? "";
			const stderr = res.stderr ?? "";
			return { status: res.status, stdout, stderr, combined: `${stdout}\n${stderr}` };
		},
		spawnAsync(args = [`v${opts.targetBundle.version}`], extraEnv) {
			const child = spawn("bash", [SCRIPT_PATH, ...args], {
				env: baseEnv(extraEnv),
				stdio: ["ignore", "pipe", "pipe"],
			});
			let stdout = "";
			let stderr = "";
			child.stdout.on("data", (d) => {
				stdout += String(d);
			});
			child.stderr.on("data", (d) => {
				stderr += String(d);
			});
			const done = new Promise<{ status: number | null; stdout: string; stderr: string; combined: string }>(
				(resolve) => {
					child.on("close", (code) => {
						resolve({ status: code, stdout, stderr, combined: `${stdout}\n${stderr}` });
					});
				},
			);
			return { child, done };
		},
		readSystemctlLog() {
			return fs.readFileSync(systemctlLog, "utf8").trim().split("\n").filter(Boolean);
		},
		readSystemdRunLog() {
			return fs.readFileSync(systemdRunLog, "utf8").trim().split("\n").filter(Boolean);
		},
		readCurlLog() {
			return fs.readFileSync(curlLog, "utf8").trim().split("\n").filter(Boolean);
		},
		cleanup() {
			fs.rmSync(rootDir, { recursive: true, force: true });
		},
	};
}

describe("M0-08-T2: scripts/update-server.sh upgrade/downgrade/rollback contract", { skip: !IS_LINUX }, () => {
	it("1. upgrades 0.8.2 (legacy-json) -> 0.8.2 (sqlite) without false 'already on version' exit and retries 503 BOOT_IN_PROGRESS", () => {
		const h = createHarness({
			currentBundle: { version: "0.8.2", meta: null },
			targetBundle: { version: "0.8.2", meta: { storageEngine: "sqlite", dbSchemaVersion: 1 } },
			curl: {
				healthSteps: [
					{ status: 503, body: { ok: false, retryable: true, code: "BOOT_IN_PROGRESS", error: "Booting" } },
					{ status: 503, body: { ok: false, retryable: true, code: "BOOT_IN_PROGRESS", error: "Migrating" } },
					{ status: 200, body: { ok: true } },
				],
			},
		});
		try {
			const res = h.run(["v0.8.2"]);
			assert.equal(res.status, 0, res.combined);
			assert.ok(fs.existsSync(path.join(h.standaloneDir, "lh-bundle-meta.json")));
			assert.equal(fs.existsSync(h.prevDir), false, "standalone.prev should be removed after healthy upgrade");
			const healthCalls = h.readCurlLog().filter((u) => u.includes("/api/health"));
			assert.equal(healthCalls.length, 3, "should poll until 200 { ok: true }");

			// Re-running same version AND same capability without LH_FORCE_UPDATE=1 exits 0 without restarting
			const second = h.run(["v0.8.2"]);
			assert.equal(second.status, 0, second.combined);
			assert.match(second.combined, /already on version/i);
		} finally {
			h.cleanup();
		}
	});

	it("2. resolves the single supported literal EnvironmentFile= and rejects multiple files before stop", () => {
		// 2a: the supported subset is one mandatory literal EnvironmentFile= with LH_DATA_DIR and PORT.
		const hUpgrade = createHarness({
			currentBundle: { version: "0.8.2", meta: null },
			targetBundle: { version: "0.8.2", meta: { storageEngine: "sqlite", dbSchemaVersion: 1 } },
			createEnvFile: false,
		});
		try {
			const envBase = path.join(hUpgrade.rootDir, "etc", "learnharness", "00-base.env");
			fs.mkdirSync(path.dirname(envBase), { recursive: true });
			fs.writeFileSync(envBase, `LH_DATA_DIR="${hUpgrade.dataDir}"\nPORT=8443\n`, "utf8");

			const state = JSON.parse(fs.readFileSync(hUpgrade.stateFile, "utf8")) as MockSystemctlConfig;
			state.showProperties = [
				"Environment=",
				`EnvironmentFiles=${envBase} (ignore_errors=no)`,
				"UnsetEnvironment=",
				"ActiveState=inactive",
				"MainPID=0",
			].join("\n");
			fs.writeFileSync(hUpgrade.stateFile, JSON.stringify(state, null, 2));

			const okRes = hUpgrade.run(["v0.8.2"]);
			assert.equal(okRes.status, 0, okRes.combined);
			const healthUrls = hUpgrade.readCurlLog().filter((u) => u.includes("/api/health"));
			assert.ok(
				healthUrls.some((u) => u === "http://127.0.0.1:8443/api/health"),
				`expected health poll on PORT=8443 from the single EnvironmentFile, got: ${healthUrls.join(", ")}`,
			);
		} finally {
			hUpgrade.cleanup();
		}

		// 2b: multiple EnvironmentFiles= are outside the supported subset and must fail before stopping.
		const hDowngrade = createHarness({
			currentBundle: { version: "0.9.0", meta: { storageEngine: "sqlite", dbSchemaVersion: 1 } },
			targetBundle: { version: "0.8.2", meta: null },
			createEnvFile: false,
		});
		try {
			const envA = path.join(hDowngrade.rootDir, "etc", "learnharness", "a.env");
			const envB = path.join(hDowngrade.rootDir, "etc", "learnharness", "b.env");
			fs.mkdirSync(path.dirname(envA), { recursive: true });
			fs.writeFileSync(envA, `LH_DATA_DIR=${hDowngrade.dataDir}\nPORT=3000\n`, "utf8");
			fs.writeFileSync(envB, "NODE_ENV=production\n", "utf8");
			createSqliteDb(path.join(hDowngrade.dataDir, "learnharness.db"), 1);

			const state = JSON.parse(fs.readFileSync(hDowngrade.stateFile, "utf8")) as MockSystemctlConfig;
			state.showProperties = [
				"Environment=",
				`EnvironmentFiles=${envA} (ignore_errors=no)`,
				`EnvironmentFiles=${envB} (ignore_errors=no)`,
				"UnsetEnvironment=",
				"ActiveState=inactive",
				"MainPID=0",
			].join("\n");
			fs.writeFileSync(hDowngrade.stateFile, JSON.stringify(state, null, 2));

			const res = hDowngrade.run(["v0.8.2"]);
			assert.notEqual(res.status, 0, "multiple EnvironmentFiles must fail closed");
			assert.match(res.combined, /SYSTEMD_ENV_UNSUPPORTED/);
			assert.ok(
				!hDowngrade.readSystemctlLog().some((line) => line.startsWith("stop ")),
				"must abort before systemctl stop",
			);
			assert.ok(fs.existsSync(path.join(hDowngrade.dataDir, "learnharness.db")));
		} finally {
			hDowngrade.cleanup();
		}
	});

	it("3. fails closed when UnsetEnvironment clears LH_DATA_DIR, an earlier required EnvironmentFile is missing, or an explicit LH_DATA_DIR override is set", () => {
		const h = createHarness({
			currentBundle: { version: "0.8.2", meta: null },
			targetBundle: { version: "0.8.2", meta: { storageEngine: "sqlite", dbSchemaVersion: 1 } },
		});
		try {
			// Case A: UnsetEnvironment=LH_DATA_DIR is outside the supported subset.
			const state = JSON.parse(fs.readFileSync(h.stateFile, "utf8")) as MockSystemctlConfig;
			state.showProperties = [
				"Environment=",
				`EnvironmentFiles=${h.envFile} (ignore_errors=no)`,
				"UnsetEnvironment=LH_DATA_DIR",
				"ActiveState=inactive",
				"MainPID=0",
			].join("\n");
			fs.writeFileSync(h.stateFile, JSON.stringify(state, null, 2));

			const resUnset = h.run(["v0.8.2"]);
			assert.notEqual(resUnset.status, 0, "UnsetEnvironment=LH_DATA_DIR must fail closed");
			assert.match(resUnset.combined, /SYSTEMD_ENV_UNSUPPORTED/);
			assert.ok(!h.readSystemctlLog().some((l) => l.startsWith("stop ")));

			// Case B: the single required EnvironmentFile is missing.
			state.showProperties = [
				"Environment=",
				`EnvironmentFiles=${path.join(h.rootDir, "missing-required.env")} (ignore_errors=no)`,
				"UnsetEnvironment=",
				"ActiveState=inactive",
				"MainPID=0",
			].join("\n");
			fs.writeFileSync(h.stateFile, JSON.stringify(state, null, 2));

			const resMissing = h.run(["v0.8.2"]);
			assert.notEqual(resMissing.status, 0, "missing required EnvironmentFile must fail closed");
			assert.match(resMissing.combined, /DATA_DIR_UNRESOLVABLE/);
			assert.ok(!h.readSystemctlLog().some((l) => l.startsWith("stop ")));

			// Case C: explicit LH_DATA_DIR override is rejected even with an otherwise valid unit.
			state.showProperties = [
				"Environment=",
				`EnvironmentFiles=${h.envFile} (ignore_errors=no)`,
				"UnsetEnvironment=",
				"ActiveState=inactive",
				"MainPID=0",
			].join("\n");
			fs.writeFileSync(h.stateFile, JSON.stringify(state, null, 2));

			const resOverride = h.run(["v0.8.2"], { LH_DATA_DIR: path.join(h.dataDir, "override") });
			assert.equal(resOverride.status, 1, "explicit LH_DATA_DIR override must fail closed");
			assert.match(resOverride.combined, /SYSTEMD_ENV_UNSUPPORTED/);
			assert.ok(!h.readSystemctlLog().some((l) => l.startsWith("stop ")));
		} finally {
			h.cleanup();
		}
	});

	it("4. pre-upgrade guard blocks legacy-json and corrupt-meta target for every SQLite/migration/recovery/lock marker", () => {
		const markers = [
			"learnharness.db",
			"learnharness.db-wal",
			"learnharness.db-shm",
			"learnharness.db-journal",
			"learnharness.db.migrating.123",
			".migrating.456",
			".restore-rollback-abc",
			".restore-committed",
			".restore-stage-xyz",
			".replace-journal.json",
			".profile.lock",
		];

		for (const marker of markers) {
			const h = createHarness({
				currentBundle: { version: "0.9.0", meta: { storageEngine: "sqlite", dbSchemaVersion: 1 } },
				targetBundle: { version: "0.8.2", meta: null },
			});
			try {
				const markerPath = path.join(h.dataDir, marker);
				if (marker === "learnharness.db") {
					createSqliteDb(markerPath, 1);
				} else {
					fs.writeFileSync(markerPath, "marker", "utf8");
				}
				const res = h.run(["v0.8.2"]);
				assert.notEqual(res.status, 0, `marker ${marker} must block downgrade`);
				assert.match(res.combined, /SQLITE_DOWNGRADE_BLOCKED/, `marker ${marker} diagnostic`);
				assert.ok(!h.readSystemctlLog().some((l) => l.startsWith("stop ")), `marker ${marker} must stop before systemctl stop`);
			} finally {
				h.cleanup();
			}
		}

		// Corrupt lh-bundle-meta.json -> unknown -> blocked when marker exists
		const hCorrupt = createHarness({
			currentBundle: { version: "0.9.0", meta: { storageEngine: "sqlite", dbSchemaVersion: 1 } },
			targetBundle: { version: "0.9.1", meta: "{not-valid-json" },
		});
		try {
			createSqliteDb(path.join(hCorrupt.dataDir, "learnharness.db"), 1);
			const res = hCorrupt.run(["v0.9.1"]);
			assert.notEqual(res.status, 0, "corrupt lh-bundle-meta.json must fail closed");
			assert.match(res.combined, /SQLITE_DOWNGRADE_BLOCKED/);
		} finally {
			hCorrupt.cleanup();
		}
	});

	it("5. enforces actual SQLite schema compatibility (PRAGMA user_version including uncheckpointed WAL) without mutating LH_DATA_DIR", () => {
		// 5a: DB with uncheckpointed WAL user_version = 2 vs target dbSchemaVersion = 1 -> blocked, LH_DATA_DIR untouched
		const hWal = createHarness({
			currentBundle: { version: "0.9.2", meta: { storageEngine: "sqlite", dbSchemaVersion: 2 } },
			targetBundle: { version: "0.9.1", meta: { storageEngine: "sqlite", dbSchemaVersion: 1 } },
		});
		try {
			createSqliteDb(path.join(hWal.dataDir, "learnharness.db"), 2, { keepWalUncheckpointed: true });
			const beforeEntries = fs.readdirSync(hWal.dataDir).sort();
			const res = hWal.run(["v0.9.1"]);
			assert.notEqual(res.status, 0, "user_version=2 DB must block downgrade to dbSchemaVersion=1");
			assert.match(res.combined, /SQLITE_SCHEMA_INCOMPATIBLE/);
			const afterEntries = fs.readdirSync(hWal.dataDir).sort();
			assert.deepEqual(afterEntries, beforeEntries, "must never create -shm/-wal or mutate LH_DATA_DIR");
			assert.ok(!hWal.readSystemctlLog().some((l) => l.startsWith("stop ")));
		} finally {
			hWal.cleanup();
		}

		// 5b: Corrupt (non-SQLite) learnharness.db -> fail-closed SQLITE_SCHEMA_UNREADABLE
		const hBadDb = createHarness({
			currentBundle: { version: "0.9.0", meta: { storageEngine: "sqlite", dbSchemaVersion: 1 } },
			targetBundle: { version: "0.9.1", meta: { storageEngine: "sqlite", dbSchemaVersion: 1 } },
		});
		try {
			fs.writeFileSync(path.join(hBadDb.dataDir, "learnharness.db"), "NOT A SQLITE FILE", "utf8");
			const res = hBadDb.run(["v0.9.1"]);
			assert.notEqual(res.status, 0, "corrupt learnharness.db must fail closed");
			assert.match(res.combined, /SQLITE_SCHEMA_UNREADABLE/);
		} finally {
			hBadDb.cleanup();
		}
	});

	it("6. fails fast on 503 retryable=false (PROFILE_LOCKED) with diagnostics and §6.4 reference", () => {
		const lockPath = path.join("/var/lib/learnharness/data", ".profile.lock");
		const h = createHarness({
			currentBundle: { version: "0.9.0", meta: { storageEngine: "sqlite", dbSchemaVersion: 1 } },
			targetBundle: { version: "0.9.1", meta: { storageEngine: "sqlite", dbSchemaVersion: 1 } },
			curl: {
				healthSteps: [
					{
						status: 503,
						body: {
							ok: false,
							retryable: false,
							code: "PROFILE_LOCKED",
							error: "Profile is locked by another writer",
							lockPath,
						},
					},
					{ status: 200, body: { ok: true } }, // rollback health succeeds
				],
			},
		});
		try {
			const res = h.run(["v0.9.1"], { LH_HEALTH_TIMEOUT_SECONDS: "30" });
			assert.notEqual(res.status, 0);
			assert.match(res.combined, /PROFILE_LOCKED/);
			assert.match(res.combined, /Profile is locked by another writer/);
			assert.match(res.combined, /\.profile\.lock/);
			assert.match(res.combined, /docs\/setup-and-operation\.md/);
			const healthCalls = h.readCurlLog().filter((u) => u.includes("/api/health"));
			// 1 call for upgrade (fail-fast) + 1 call for rollback readiness
			assert.equal(healthCalls.length, 2, "must fail fast on 503 retryable=false without polling loop");
		} finally {
			h.cleanup();
		}
	});

	it("7. stops service completely BEFORE final marker check and blocks rollback to legacy-json after learnharness.db is published", () => {
		const h = createHarness({
			currentBundle: { version: "0.8.2", meta: null },
			targetBundle: { version: "0.8.2", meta: { storageEngine: "sqlite", dbSchemaVersion: 1 } },
			systemctl: {
				// Simulate the marker appearing only when the new server finishes stopping (proving stop runs before marker check)
				onStopCreateMarker: "learnharness.db",
			},
			curl: {
				healthSteps: [
					{ status: 503, body: { ok: false, retryable: false, code: "BOOT_FAILED", error: "Boot failed" } },
				],
			},
		});
		try {
			const res = h.run(["v0.8.2"]);
			assert.notEqual(res.status, 0);
			assert.match(res.combined, /SQLITE_PUBLISHED_ROLLBACK_BLOCKED/);
			const state = JSON.parse(fs.readFileSync(h.stateFile, "utf8")) as MockSystemctlConfig;
			assert.equal(state.active, false, "service must remain stopped when rollback is blocked");
			assert.ok(fs.existsSync(h.prevDir), "standalone.prev must remain untouched");
			assert.ok(fs.existsSync(path.join(h.standaloneDir, "lh-bundle-meta.json")), "new SQLite bundle stays in place");
		} finally {
			h.cleanup();
		}
	});

	it("8. blocks rollback when new version upgraded SQLite PRAGMA user_version beyond previous bundle dbSchemaVersion", () => {
		const h = createHarness({
			currentBundle: { version: "0.9.0", meta: { storageEngine: "sqlite", dbSchemaVersion: 1 } },
			targetBundle: { version: "0.9.1", meta: { storageEngine: "sqlite", dbSchemaVersion: 2 } },
			systemctl: {
				onStartCreateMarker: "learnharness.db",
				onStartSetDbUserVersion: 2,
			},
			curl: {
				healthSteps: [
					{ status: 503, body: { ok: false, retryable: false, code: "BOOT_FAILED", error: "Schema v2 boot error" } },
				],
			},
		});
		try {
			const res = h.run(["v0.9.1"]);
			assert.notEqual(res.status, 0);
			assert.match(res.combined, /SQLITE_SCHEMA_ROLLBACK_BLOCKED/);
			const state = JSON.parse(fs.readFileSync(h.stateFile, "utf8")) as MockSystemctlConfig;
			assert.equal(state.active, false, "service must remain stopped");
			assert.ok(fs.existsSync(h.prevDir), "standalone.prev must remain untouched");
		} finally {
			h.cleanup();
		}
	});

	it("9. verifies real readiness after allowed rollback and honestly reports ROLLBACK_HEALTH_FAILED if rollback stays unhealthy", () => {
		// 9a: Allowed rollback that becomes healthy
		const hOk = createHarness({
			currentBundle: { version: "0.9.0", meta: { storageEngine: "sqlite", dbSchemaVersion: 1 } },
			targetBundle: { version: "0.9.1", meta: { storageEngine: "sqlite", dbSchemaVersion: 1 } },
			curl: {
				healthSteps: [
					{ status: 503, body: { ok: false, retryable: false, code: "BOOT_FAILED", error: "New build broken" } },
					{ status: 200, body: { ok: true } },
				],
			},
		});
		try {
			createSqliteDb(path.join(hOk.dataDir, "learnharness.db"), 1);
			const res = hOk.run(["v0.9.1"]);
			assert.notEqual(res.status, 0, "failed upgrade must still exit 1 after rollback");
			const restoredPkg = JSON.parse(fs.readFileSync(path.join(hOk.standaloneDir, "package.json"), "utf8")) as { version: string };
			assert.equal(restoredPkg.version, "0.9.0");
			assert.match(res.combined, /Rollback succeeded/i);
		} finally {
			hOk.cleanup();
		}

		// 9b: Allowed rollback where rolled-back service fails health -> ROLLBACK_HEALTH_FAILED
		const hFail = createHarness({
			currentBundle: { version: "0.9.0", meta: { storageEngine: "sqlite", dbSchemaVersion: 1 } },
			targetBundle: { version: "0.9.1", meta: { storageEngine: "sqlite", dbSchemaVersion: 1 } },
			curl: {
				healthSteps: [
					{ status: 503, body: { ok: false, retryable: false, code: "BOOT_FAILED", error: "New build broken" } },
					{ status: 503, body: { ok: false, retryable: false, code: "BOOT_FAILED", error: "Previous build also broken" } },
				],
			},
		});
		try {
			const res = hFail.run(["v0.9.1"]);
			assert.notEqual(res.status, 0);
			assert.match(res.combined, /ROLLBACK_HEALTH_FAILED/);
			assert.doesNotMatch(res.combined, /Rollback complete|Rollback succeeded/i);
		} finally {
			hFail.cleanup();
		}
	});

	it("10. fails closed on errors during rollback (service refuses to stop, missing PREV_DIR, or invalid poll interval)", () => {
		// 10a: service refuses to stop during rollback -> ROLLBACK_STOP_FAILED
		const hStop = createHarness({
			currentBundle: { version: "0.9.0", meta: { storageEngine: "sqlite", dbSchemaVersion: 1 } },
			targetBundle: { version: "0.9.1", meta: { storageEngine: "sqlite", dbSchemaVersion: 1 } },
			systemctl: {
				failStopOnCall: 2,
				mainPid: process.pid,
			},
			curl: {
				healthSteps: [
					{ status: 503, body: { ok: false, retryable: false, code: "BOOT_FAILED", error: "Broken" } },
				],
			},
		});
		try {
			const res = hStop.run(["v0.9.1"]);
			assert.notEqual(res.status, 0);
			assert.match(res.combined, /ROLLBACK_STOP_FAILED/);
			assert.ok(fs.existsSync(hStop.standaloneDir), "must not delete standalone when rollback stop fails");
			assert.ok(fs.existsSync(hStop.prevDir), "must not touch standalone.prev when rollback stop fails");
		} finally {
			hStop.cleanup();
		}

		// 10b: standalone.prev disappears before rollback -> ROLLBACK_PREV_MISSING (standalone preserved)
		const hPrev = createHarness({
			currentBundle: { version: "0.9.0", meta: { storageEngine: "sqlite", dbSchemaVersion: 1 } },
			targetBundle: { version: "0.9.1", meta: { storageEngine: "sqlite", dbSchemaVersion: 1 } },
			systemctl: { onStartRemovePrevDir: true },
			curl: {
				healthSteps: [
					{ status: 503, body: { ok: false, retryable: false, code: "BOOT_FAILED", error: "Broken" } },
				],
			},
		});
		try {
			const res = hPrev.run(["v0.9.1"]);
			assert.notEqual(res.status, 0);
			assert.match(res.combined, /ROLLBACK_PREV_MISSING/);
			assert.ok(fs.existsSync(hPrev.standaloneDir), "must preserve standalone when PREV_DIR is missing");
		} finally {
			hPrev.cleanup();
		}

		// 10c: invalid LH_HEALTH_POLL_INTERVAL_SECONDS or tag traversal rejected up front
		const hVal = createHarness({
			currentBundle: { version: "0.9.0", meta: { storageEngine: "sqlite", dbSchemaVersion: 1 } },
			targetBundle: { version: "0.9.1", meta: { storageEngine: "sqlite", dbSchemaVersion: 1 } },
		});
		try {
			const badInterval = hVal.run(["v0.9.1"], { LH_HEALTH_POLL_INTERVAL_SECONDS: "abc" });
			assert.notEqual(badInterval.status, 0);
			assert.match(badInterval.combined, /Invalid LH_HEALTH_POLL_INTERVAL_SECONDS/);

			const badTag = hVal.run(["../evil"]);
			assert.notEqual(badTag.status, 0);
			assert.match(badTag.combined, /Invalid release tag/);
		} finally {
			hVal.cleanup();
		}
	});

	it("11. rejects concurrent update-server.sh runs non-blockingly without deleting the active run's staging directory", async () => {
		const gateFile = path.join(os.tmpdir(), `lh-gate-${Date.now()}-${Math.random().toString(16).slice(2)}`);
		const readyFile = `${gateFile}.ready`;
		const h = createHarness({
			currentBundle: { version: "0.9.0", meta: { storageEngine: "sqlite", dbSchemaVersion: 1 } },
			targetBundle: { version: "0.9.1", meta: { storageEngine: "sqlite", dbSchemaVersion: 1 } },
			curl: {
				downloadGateFile: gateFile,
				downloadReadyFile: readyFile,
				healthSteps: [{ status: 200, body: { ok: true } }],
			},
		});
		let first: ReturnType<Harness["spawnAsync"]> | null = null;
		try {
			first = h.spawnAsync(["v0.9.1"]);
			// Wait until first process has acquired the lock and reached curl download
			const deadline = Date.now() + 8000;
			while (!fs.existsSync(readyFile) && Date.now() < deadline) {
				await new Promise((r) => setTimeout(r, 50));
			}
			assert.ok(fs.existsSync(readyFile), "first updater should have reached download phase");

			// Create a sentinel in STAGE_DIR to verify the second run's cleanup trap does NOT wipe it
			fs.mkdirSync(h.stageDir, { recursive: true });
			const sentinel = path.join(h.stageDir, "keep-me");
			fs.writeFileSync(sentinel, "active-run", "utf8");

			const second = h.run(["v0.9.1"]);
			assert.notEqual(second.status, 0, "concurrent updater must fail fast");
			assert.match(second.combined, /UPDATE_ALREADY_IN_PROGRESS/);
			assert.ok(fs.existsSync(sentinel), "rejected concurrent updater must NOT remove active STAGE_DIR");

			// Release first run and confirm it finishes cleanly
			fs.writeFileSync(gateFile, "go", "utf8");
			const firstRes = await first.done;
			assert.equal(firstRes.status, 0, firstRes.combined);
		} finally {
			fs.writeFileSync(gateFile, "go", "utf8");
			if (first && first.child.exitCode === null) {
				first.child.kill("SIGKILL");
				await first.done;
			}
			fs.rmSync(gateFile, { force: true });
			fs.rmSync(readyFile, { force: true });
			h.cleanup();
		}
	});

	it("12. fails closed when systemctl show is unavailable; preserves Semver schema 1/2 and reports ROLLBACK_START_FAILED", () => {
		// 12a: systemctl show unavailable -> no ENV_FILE fallback; fail before any stop/swap.
		const hNoShow = createHarness({
			currentBundle: { version: "0.8.2", meta: null },
			targetBundle: { version: "0.9.0", meta: null },
			systemctl: { showExitCode: 1, showProperties: "" },
			curl: { healthSteps: [{ status: 200, body: { ok: true } }] },
		});
		try {
			createSqliteDb(path.join(hNoShow.dataDir, "learnharness.db"), 1);
			const res = hNoShow.run(["v0.9.0"]);
			assert.equal(res.status, 1, res.combined);
			assert.match(res.combined, /SYSTEMD_ENV_UNSUPPORTED/);
			assert.ok(!hNoShow.readSystemctlLog().some((line) => line.startsWith("stop ")));
			assert.ok(fs.existsSync(path.join(hNoShow.standaloneDir, "server.js")));
		} finally {
			hNoShow.cleanup();
		}

		// 12b: valid unit with Semver >=0.9.0 fallback without meta -> schema 1 passes, schema 2 is blocked.
		const hSemver = createHarness({
			currentBundle: { version: "0.8.2", meta: null },
			targetBundle: { version: "0.9.0", meta: null },
			curl: { healthSteps: [{ status: 200, body: { ok: true } }] },
		});
		try {
			createSqliteDb(path.join(hSemver.dataDir, "learnharness.db"), 1);
			const okRes = hSemver.run(["v0.9.0"]);
			assert.equal(okRes.status, 0, okRes.combined);

			createSqliteDb(path.join(hSemver.dataDir, "learnharness.db"), 2);
			const blockedRes = hSemver.run(["v0.9.0"], { LH_FORCE_UPDATE: "1" });
			assert.equal(blockedRes.status, 1, blockedRes.combined);
			assert.match(blockedRes.combined, /SQLITE_SCHEMA_INCOMPATIBLE/);
		} finally {
			hSemver.cleanup();
		}

		// 12c: systemctl start fails during rollback -> ROLLBACK_START_FAILED
		const hStartFail = createHarness({
			currentBundle: { version: "0.9.0", meta: { storageEngine: "sqlite", dbSchemaVersion: 1 } },
			targetBundle: { version: "0.9.1", meta: { storageEngine: "sqlite", dbSchemaVersion: 1 } },
			systemctl: { failStartOnCall: 2 },
			curl: {
				healthSteps: [
					{ status: 503, body: { ok: false, retryable: false, code: "BOOT_FAILED", error: "New build broken" } },
				],
			},
		});
		try {
			const res = hStartFail.run(["v0.9.1"]);
			assert.notEqual(res.status, 0);
			assert.match(res.combined, /ROLLBACK_START_FAILED/);
		} finally {
			hStartFail.cleanup();
		}
	});

	it("13. resolves environment files through systemd and blocks a legacy target when LH_DATA_DIR contains an escaped space", () => {
		const spacedRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lh-update-b1-"));
		const spacedDataDir = path.join(spacedRoot, "My Profile");
		const h = createHarness({
			dataDir: spacedDataDir,
			currentBundle: { version: "0.8.2", meta: null },
			targetBundle: { version: "0.8.2", meta: null },
			envFileContent: `PORT=3000\nLH_DATA_DIR=${spacedDataDir}-decoy\n`,
			systemdRun: {
				probeEnv: ["PORT=3000", `LH_DATA_DIR=${spacedDataDir}`],
			},
		});
		try {
			createSqliteDb(path.join(spacedDataDir, "learnharness.db"), 1);
			const res = h.run(["v0.8.2"], { LH_FORCE_UPDATE: "1" });
			assert.equal(res.status, 1, res.combined);
			assert.match(res.combined, /SQLITE_DOWNGRADE_BLOCKED/);
			assert.ok(
				h.readSystemdRunLog().some((line) => line.includes("--property=EnvironmentFile=") && line.includes("--uid=learnharness")),
				"the resolver must ask systemd to parse the single EnvironmentFile as the service user",
			);
			assert.ok(fs.existsSync(path.join(h.standaloneDir, "server.js")));
		} finally {
			h.cleanup();
			fs.rmSync(spacedRoot, { recursive: true, force: true });
		}
	});

	it("14. re-checks target compatibility after stop and aborts before swapping when SQLite is published during shutdown", () => {
		const h = createHarness({
			currentBundle: { version: "0.8.2", meta: { storageEngine: "sqlite", dbSchemaVersion: 1 } },
			targetBundle: { version: "0.8.2", meta: null },
			systemctl: { onStopCreateMarker: "learnharness.db" },
		});
		try {
			const res = h.run(["v0.8.2"], { LH_FORCE_UPDATE: "1" });
			assert.equal(res.status, 1, res.combined);
			assert.match(res.combined, /SQLITE_DOWNGRADE_BLOCKED/);
			assert.ok(fs.existsSync(path.join(h.standaloneDir, "lh-bundle-meta.json")), "current SQLite bundle must not be replaced");
			assert.ok(!fs.existsSync(h.prevDir), "no swap may happen after the post-stop guard fails");
			assert.ok(
				h.readSystemctlLog().some((line) => line.startsWith("start ") && !line.includes("lh-env-probe-")),
				"the still-compatible current service must be restarted after the aborted swap",
			);
		} finally {
			h.cleanup();
		}
	});

	it("15. fails closed when is-active errors after a successful stop instead of treating it as inactive", () => {
		const h = createHarness({
			currentBundle: { version: "0.8.2", meta: { storageEngine: "sqlite", dbSchemaVersion: 1 } },
			targetBundle: { version: "0.8.2", meta: { storageEngine: "sqlite", dbSchemaVersion: 1 } },
			systemctl: { isActiveExitCode: 1 },
		});
		try {
			const res = h.run(["v0.8.2"], { LH_FORCE_UPDATE: "1" });
			assert.equal(res.status, 1, res.combined);
			assert.match(res.combined, /is-active|did not stop cleanly|STOP/i);
			assert.ok(fs.existsSync(path.join(h.standaloneDir, "lh-bundle-meta.json")));
			assert.ok(!fs.existsSync(h.prevDir));
		} finally {
			h.cleanup();
		}
	});

	it("16. fails closed when MainPID is empty or invalid after a successful stop", () => {
		const h = createHarness({
			currentBundle: { version: "0.8.2", meta: { storageEngine: "sqlite", dbSchemaVersion: 1 } },
			targetBundle: { version: "0.8.2", meta: { storageEngine: "sqlite", dbSchemaVersion: 1 } },
			systemctl: { mainPidValue: "not-a-pid" },
		});
		try {
			const res = h.run(["v0.8.2"], { LH_FORCE_UPDATE: "1" });
			assert.equal(res.status, 1, res.combined);
			assert.match(res.combined, /MainPID|did not stop cleanly|STOP/i);
			assert.ok(fs.existsSync(path.join(h.standaloneDir, "lh-bundle-meta.json")));
			assert.ok(!fs.existsSync(h.prevDir));
		} finally {
			h.cleanup();
		}
	});

	it("17. removes the private schema-probe copy when reading the copied database fails", () => {
		const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lh-update-b4-"));
		const h = createHarness({
			currentBundle: { version: "0.8.2", meta: { storageEngine: "sqlite", dbSchemaVersion: 1 } },
			targetBundle: { version: "0.8.2", meta: { storageEngine: "sqlite", dbSchemaVersion: 1 } },
		});
		try {
			fs.writeFileSync(path.join(h.dataDir, "learnharness.db"), "not a sqlite database", "utf8");
			fs.writeFileSync(path.join(h.dataDir, "learnharness.db-wal"), "wal", "utf8");
			const res = h.run(["v0.8.2"], { LH_FORCE_UPDATE: "1", TMPDIR: tmpRoot });
			assert.equal(res.status, 1, res.combined);
			assert.match(res.combined, /SQLITE_SCHEMA_UNREADABLE/);
			assert.deepEqual(
				fs.readdirSync(tmpRoot).filter((name) => name.startsWith("lh-schema-probe-")),
				[],
				"failed schema probe must not leave a private profile copy behind",
			);
		} finally {
			h.cleanup();
			fs.rmSync(tmpRoot, { recursive: true, force: true });
		}
	});

	it("18. leaves a non-SQLite current service stopped after a post-stop compatibility block", () => {
		const h = createHarness({
			currentBundle: { version: "0.8.2", meta: null },
			targetBundle: { version: "0.8.2", meta: null },
			systemctl: { onStopCreateMarker: "learnharness.db" },
		});
		try {
			const res = h.run(["v0.8.2"], { LH_FORCE_UPDATE: "1" });
			assert.equal(res.status, 1, res.combined);
			assert.match(res.combined, /SQLITE_DOWNGRADE_BLOCKED/);
			assert.ok(fs.existsSync(path.join(h.standaloneDir, "server.js")));
			assert.ok(!fs.existsSync(h.prevDir));
			assert.ok(
				!h.readSystemctlLog().some((line) => line.startsWith("start ") && !line.includes("lh-env-probe-")),
				"a non-SQLite current bundle must not be restarted after the post-stop guard fails",
			);
		} finally {
			h.cleanup();
		}
	});

	it("19. fails closed when systemctl show MainPID exits non-zero after a successful stop", () => {
		const h = createHarness({
			currentBundle: { version: "0.8.2", meta: { storageEngine: "sqlite", dbSchemaVersion: 1 } },
			targetBundle: { version: "0.8.2", meta: { storageEngine: "sqlite", dbSchemaVersion: 1 } },
			systemctl: { mainPidExitCode: 1 },
		});
		try {
			const res = h.run(["v0.8.2"], { LH_FORCE_UPDATE: "1" });
			assert.equal(res.status, 1, res.combined);
			assert.match(res.combined, /MainPID|did not stop cleanly|STOP/i);
			assert.ok(fs.existsSync(path.join(h.standaloneDir, "lh-bundle-meta.json")));
			assert.ok(!fs.existsSync(h.prevDir));
		} finally {
			h.cleanup();
		}
	});

	it("20. fails closed when systemctl show MainPID returns an empty value", () => {
		const h = createHarness({
			currentBundle: { version: "0.8.2", meta: { storageEngine: "sqlite", dbSchemaVersion: 1 } },
			targetBundle: { version: "0.8.2", meta: { storageEngine: "sqlite", dbSchemaVersion: 1 } },
			systemctl: { mainPidValue: "" },
		});
		try {
			const res = h.run(["v0.8.2"], { LH_FORCE_UPDATE: "1" });
			assert.equal(res.status, 1, res.combined);
			assert.match(res.combined, /MainPID|did not stop cleanly|STOP/i);
			assert.ok(fs.existsSync(path.join(h.standaloneDir, "lh-bundle-meta.json")));
			assert.ok(!fs.existsSync(h.prevDir));
		} finally {
			h.cleanup();
		}
	});

	it("21. rejects an optional EnvironmentFile glob before any stop", () => {
		const globRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lh-update-b1-glob-"));
		const confDir = path.join(globRoot, "conf.d");
		const realDataDir = path.join(globRoot, "profile");
		fs.mkdirSync(confDir, { recursive: true });
		fs.mkdirSync(realDataDir, { recursive: true });
		fs.writeFileSync(path.join(confDir, "10-data.conf"), `LH_DATA_DIR=${realDataDir}\nPORT=3000\n`, "utf8");
		const h = createHarness({
			dataDir: realDataDir,
			currentBundle: { version: "0.8.2", meta: null },
			targetBundle: { version: "0.8.2", meta: null },
			envFileContent: `PORT=3000\nLH_DATA_DIR=${realDataDir}\n`,
			systemctl: {
				showProperties: [
					"Environment=",
					`EnvironmentFiles=${confDir}/*.conf (ignore_errors=yes)`,
					"UnsetEnvironment=",
				].join("\n"),
			},
		});
		try {
			createSqliteDb(path.join(realDataDir, "learnharness.db"), 1);
			const res = h.run(["v0.8.2"], { LH_FORCE_UPDATE: "1" });
			assert.equal(res.status, 1, res.combined);
			assert.match(res.combined, /SYSTEMD_ENV_UNSUPPORTED/);
			assert.match(res.combined, /glob patterns|optional EnvironmentFile/);
			assert.ok(fs.existsSync(path.join(h.standaloneDir, "server.js")));
			assert.ok(!fs.existsSync(h.prevDir));
			assert.ok(!h.readSystemctlLog().some((line) => line.startsWith("stop ")));
		} finally {
			h.cleanup();
			fs.rmSync(globRoot, { recursive: true, force: true });
		}
	});

	it("22. leaves the current service stopped when the published database schema exceeds the current bundle", () => {
		const h = createHarness({
			currentBundle: { version: "0.8.2", meta: { storageEngine: "sqlite", dbSchemaVersion: 1 } },
			targetBundle: { version: "0.8.2", meta: null },
			systemctl: { onStopCreateMarker: "learnharness.db", onStopCreateMarkerUserVersion: 2 },
		});
		try {
			const res = h.run(["v0.8.2"], { LH_FORCE_UPDATE: "1" });
			assert.equal(res.status, 1, res.combined);
			assert.match(res.combined, /SQLITE_SCHEMA_CURRENT_INCOMPATIBLE/);
			assert.ok(
				fs.existsSync(path.join(h.standaloneDir, "lh-bundle-meta.json")),
				"the current SQLite bundle must not be replaced",
			);
			assert.ok(!fs.existsSync(h.prevDir), "no swap may happen after the post-stop guard fails");
			assert.ok(
				!h.readSystemctlLog().some((line) => line.startsWith("start ") && !line.includes("lh-env-probe-")),
				"an incompatible current bundle must not be restarted",
			);
		} finally {
			h.cleanup();
		}
	});

	it("23. leaves the current service stopped when the published database is a broken symlink", () => {
		const h = createHarness({
			currentBundle: { version: "0.8.2", meta: { storageEngine: "sqlite", dbSchemaVersion: 1 } },
			targetBundle: { version: "0.8.2", meta: null },
			systemctl: { onStopCreateBrokenDbSymlink: true },
		});
		try {
			const res = h.run(["v0.8.2"], { LH_FORCE_UPDATE: "1" });
			assert.equal(res.status, 1, res.combined);
			assert.match(res.combined, /SQLITE_SCHEMA_UNREADABLE/);
			assert.ok(
				fs.existsSync(path.join(h.standaloneDir, "lh-bundle-meta.json")),
				"the current SQLite bundle must not be replaced",
			);
			assert.ok(!fs.existsSync(h.prevDir), "no swap may happen after the post-stop guard fails");
			assert.ok(
				!h.readSystemctlLog().some((line) => line.startsWith("start ") && !line.includes("lh-env-probe-")),
				"a database entry whose target cannot be verified must not be restarted",
			);
		} finally {
			h.cleanup();
		}
	});

	it("24. ignores unrelated Environment= values and verifies LH_DATA_DIR origin and canonical path", () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-update-b1-manager-"));
		const realDataDir = path.join(root, "profile");
		const confDir = path.join(root, "conf.d");
		fs.mkdirSync(realDataDir, { recursive: true });
		fs.mkdirSync(confDir, { recursive: true });
		const envFile = path.join(confDir, "learnharness.env");
		fs.writeFileSync(envFile, `LH_DATA_DIR=${realDataDir}\nPORT=8443\n`, "utf8");
		const h = createHarness({
			dataDir: realDataDir,
			currentBundle: { version: "0.8.2", meta: null },
			targetBundle: { version: "0.8.2", meta: null },
			createEnvFile: false,
			systemctl: {
				showProperties: [
					"Environment=LABEL=Preis\\$",
					`EnvironmentFiles=${envFile} (ignore_errors=no)`,
					"UnsetEnvironment=",
				].join("\n"),
			},
			systemdRun: {
				probeEnv: [`LH_DATA_DIR=${realDataDir}`, "PORT=8443", "LABEL=Preis$"],
			},
		});
		try {
			createSqliteDb(path.join(realDataDir, "learnharness.db"), 1);
			const res = h.run(["v0.8.2"], { LH_FORCE_UPDATE: "1" });
			assert.equal(res.status, 1, res.combined);
			assert.match(res.combined, /SQLITE_DOWNGRADE_BLOCKED/);
			const log = h.readSystemdRunLog();
			assert.ok(
				log.some((line) => line.includes("--property=EnvironmentFile=" + envFile) && line.includes("--uid=learnharness")),
				"the single supported EnvironmentFile must be probed as the service user",
			);
			assert.ok(
				log.some((line) => line.includes("--property=Environment=LH_DATA_DIR=")),
				"the probe must neutralize manager LH_DATA_DIR values",
			);
			assert.ok(
				!log.some((line) => line.includes("--property=Environment=LABEL")),
				"unrelated Environment= values must not be round-tripped through systemd-run",
			);
		} finally {
			h.cleanup();
			fs.rmSync(root, { recursive: true, force: true });
		}

		// The file does not define LH_DATA_DIR; a manager DefaultEnvironment value must not be accepted.
		const missingRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lh-update-b1-missing-"));
		const missingData = path.join(missingRoot, "profile");
		fs.mkdirSync(missingData, { recursive: true });
		const missingEnv = path.join(missingRoot, "learnharness.env");
		fs.writeFileSync(missingEnv, "PORT=3000\n", "utf8");
		const hMissing = createHarness({
			dataDir: missingData,
			currentBundle: { version: "0.8.2", meta: null },
			targetBundle: { version: "0.8.2", meta: null },
			createEnvFile: false,
			systemctl: {
				showProperties: ["Environment=", `EnvironmentFiles=${missingEnv} (ignore_errors=no)`, "UnsetEnvironment="].join("\n"),
			},
			systemdRun: { probeEnv: ["LH_DATA_DIR=", "PORT="] },
		});
		try {
			createSqliteDb(path.join(missingData, "learnharness.db"), 1);
			const res = hMissing.run(["v0.8.2"], { LH_FORCE_UPDATE: "1" });
			assert.equal(res.status, 1, res.combined);
			assert.match(res.combined, /SYSTEMD_ENV_UNSUPPORTED|DATA_DIR_UNRESOLVABLE/);
			assert.ok(!hMissing.readSystemctlLog().some((line) => line.startsWith("stop ")));
		} finally {
			hMissing.cleanup();
			fs.rmSync(missingRoot, { recursive: true, force: true });
		}

		// A non-canonical path with ".." must fail closed before the guard.
		const dotRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lh-update-b1-dotdot-"));
		const dotEnv = path.join(dotRoot, "learnharness.env");
		const dotRaw = `${dotRoot}/link/../profile`;
		fs.writeFileSync(dotEnv, `LH_DATA_DIR=${dotRaw}\nPORT=3000\n`, "utf8");
		const hDot = createHarness({
			dataDir: path.join(dotRoot, "profile"),
			currentBundle: { version: "0.8.2", meta: null },
			targetBundle: { version: "0.8.2", meta: null },
			createEnvFile: false,
			systemctl: {
				showProperties: ["Environment=", `EnvironmentFiles=${dotEnv} (ignore_errors=no)`, "UnsetEnvironment="].join("\n"),
			},
			systemdRun: { probeEnv: [`LH_DATA_DIR=${dotRaw}`, "PORT=3000"] },
		});
		try {
			const res = hDot.run(["v0.8.2"], { LH_FORCE_UPDATE: "1" });
			assert.equal(res.status, 1, res.combined);
			assert.match(res.combined, /SYSTEMD_ENV_UNSUPPORTED/);
			assert.ok(!hDot.readSystemctlLog().some((line) => line.startsWith("stop ")));
		} finally {
			hDot.cleanup();
			fs.rmSync(dotRoot, { recursive: true, force: true });
		}

		// A missing PORT in the file must fail closed; the manager value is not inferred.
		const portRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lh-update-b1-port-"));
		const portData = path.join(portRoot, "profile");
		fs.mkdirSync(portData, { recursive: true });
		const portEnv = path.join(portRoot, "learnharness.env");
		fs.writeFileSync(portEnv, `LH_DATA_DIR=${portData}\n`, "utf8");
		const hPort = createHarness({
			dataDir: portData,
			currentBundle: { version: "0.8.2", meta: null },
			targetBundle: { version: "0.8.2", meta: null },
			createEnvFile: false,
			systemctl: {
				showProperties: ["Environment=", `EnvironmentFiles=${portEnv} (ignore_errors=no)`, "UnsetEnvironment="].join("\n"),
			},
			systemdRun: { probeEnv: [`LH_DATA_DIR=${portData}`, "PORT="] },
		});
		try {
			createSqliteDb(path.join(portData, "learnharness.db"), 1);
			const res = hPort.run(["v0.8.2"], { LH_FORCE_UPDATE: "1" });
			assert.equal(res.status, 1, res.combined);
			assert.match(res.combined, /SYSTEMD_ENV_UNSUPPORTED/);
			assert.match(res.combined, /PORT/);
			assert.ok(!hPort.readSystemctlLog().some((line) => line.startsWith("stop ")));
		} finally {
			hPort.cleanup();
			fs.rmSync(portRoot, { recursive: true, force: true });
		}
	});

	it("25. rejects unsupported EnvironmentFile globs and literal unsafe paths", () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-update-b1-percent-"));
		const realDataDir = path.join(root, "profile");
		const confDir = path.join(root, "conf.d%");
		fs.mkdirSync(realDataDir, { recursive: true });
		fs.mkdirSync(confDir, { recursive: true });
		fs.writeFileSync(path.join(confDir, "10-data.conf"), `LH_DATA_DIR=${realDataDir}\nPORT=3000\n`, "utf8");
		const h = createHarness({
			dataDir: realDataDir,
			currentBundle: { version: "0.8.2", meta: null },
			targetBundle: { version: "0.8.2", meta: null },
			envFileContent: `PORT=3000\nLH_DATA_DIR=${realDataDir}\n`,
			systemctl: {
				showProperties: [
					"Environment=",
					`EnvironmentFiles=${confDir}/*.conf (ignore_errors=no)`,
					"UnsetEnvironment=",
				].join("\n"),
			},
		});
		try {
			createSqliteDb(path.join(realDataDir, "learnharness.db"), 1);
			const res = h.run(["v0.8.2"], { LH_FORCE_UPDATE: "1" });
			assert.equal(res.status, 1, res.combined);
			assert.match(res.combined, /SYSTEMD_ENV_UNSUPPORTED/);
			assert.match(res.combined, /glob patterns|unsupported characters/);
			assert.ok(fs.existsSync(path.join(h.standaloneDir, "server.js")));
			assert.ok(!fs.existsSync(h.prevDir));
			assert.ok(!h.readSystemctlLog().some((line) => line.startsWith("stop ")));
		} finally {
			h.cleanup();
			fs.rmSync(root, { recursive: true, force: true });
		}

		// A literal quote must not be removed by shell-style parsing and turn into a different safe path.
		const quoteRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lh-update-b1-quote-"));
		const quoteData = path.join(quoteRoot, "profile");
		fs.mkdirSync(quoteData, { recursive: true });
		createSqliteDb(path.join(quoteData, "learnharness.db"), 1);
		const sanitizedFile = path.join(quoteRoot, "lhquoted.env");
		fs.writeFileSync(sanitizedFile, `LH_DATA_DIR=${quoteData}\nPORT=3000\n`, "utf8");
		const hQuote = createHarness({
			dataDir: quoteData,
			currentBundle: { version: "0.8.2", meta: null },
			targetBundle: { version: "0.8.2", meta: null },
			createEnvFile: false,
			systemctl: {
				showProperties: [
					"Environment=",
					`EnvironmentFiles=${quoteRoot}/lh"quoted".env (ignore_errors=no)`,
					"UnsetEnvironment=",
				].join("\n"),
			},
		});
		try {
			const res = hQuote.run(["v0.8.2"], { LH_FORCE_UPDATE: "1" });
			assert.equal(res.status, 1, res.combined);
			assert.match(res.combined, /SYSTEMD_ENV_UNSUPPORTED/);
			assert.ok(!hQuote.readSystemctlLog().some((line) => line.startsWith("stop ")));
		} finally {
			hQuote.cleanup();
			fs.rmSync(quoteRoot, { recursive: true, force: true });
		}

		// A service-specific BindPaths mount can expose a different profile and must fail closed.
		const bindRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lh-update-b1-bind-"));
		const bindData = path.join(bindRoot, "profile");
		fs.mkdirSync(bindData, { recursive: true });
		const bindEnv = path.join(bindRoot, "learnharness.env");
		fs.writeFileSync(bindEnv, `LH_DATA_DIR=${bindData}\nPORT=3000\n`, "utf8");
		const hBind = createHarness({
			dataDir: bindData,
			currentBundle: { version: "0.8.2", meta: null },
			targetBundle: { version: "0.8.2", meta: null },
			createEnvFile: false,
			systemctl: {
				showProperties: [
					"Environment=",
					`EnvironmentFiles=${bindEnv} (ignore_errors=no)`,
					`BindPaths=/tmp/other-profile:${bindData}`,
					"UnsetEnvironment=",
				].join("\n"),
			},
		});
		try {
			createSqliteDb(path.join(bindData, "learnharness.db"), 1);
			const res = hBind.run(["v0.8.2"], { LH_FORCE_UPDATE: "1" });
			assert.equal(res.status, 1, res.combined);
			assert.match(res.combined, /SYSTEMD_ENV_UNSUPPORTED/);
			assert.match(res.combined, /BindPaths/);
			assert.ok(!hBind.readSystemctlLog().some((line) => line.startsWith("stop ")));
		} finally {
			hBind.cleanup();
			fs.rmSync(bindRoot, { recursive: true, force: true });
		}

		// A TemporaryFileSystem over the profile path is likewise unsupported.
		const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lh-update-b1-tmpfs-"));
		const tmpData = path.join(tmpRoot, "profile");
		fs.mkdirSync(tmpData, { recursive: true });
		const tmpEnv = path.join(tmpRoot, "learnharness.env");
		fs.writeFileSync(tmpEnv, `LH_DATA_DIR=${tmpData}\nPORT=3000\n`, "utf8");
		const hTmp = createHarness({
			dataDir: tmpData,
			currentBundle: { version: "0.8.2", meta: null },
			targetBundle: { version: "0.8.2", meta: null },
			createEnvFile: false,
			systemctl: {
				showProperties: [
					"Environment=",
					`EnvironmentFiles=${tmpEnv} (ignore_errors=no)`,
					"TemporaryFileSystem=/var/lib/learnharness",
					"UnsetEnvironment=",
				].join("\n"),
			},
		});
		try {
			createSqliteDb(path.join(tmpData, "learnharness.db"), 1);
			const res = hTmp.run(["v0.8.2"], { LH_FORCE_UPDATE: "1" });
			assert.equal(res.status, 1, res.combined);
			assert.match(res.combined, /SYSTEMD_ENV_UNSUPPORTED/);
			assert.match(res.combined, /TemporaryFileSystem/);
			assert.ok(!hTmp.readSystemctlLog().some((line) => line.startsWith("stop ")));
		} finally {
			hTmp.cleanup();
			fs.rmSync(tmpRoot, { recursive: true, force: true });
		}
	});

	it("26. rejects PORT outside 1..65535 before any stop", () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-update-c1-port-"));
		const dataDir = path.join(root, "profile");
		fs.mkdirSync(dataDir, { recursive: true });
		const h = createHarness({
			dataDir,
			currentBundle: { version: "0.8.2", meta: null },
			targetBundle: { version: "0.8.2", meta: { storageEngine: "sqlite", dbSchemaVersion: 1 } },
			envFileContent: `LH_DATA_DIR=${dataDir}\nPORT=65536\n`,
		});
		try {
			createSqliteDb(path.join(dataDir, "learnharness.db"), 1);
			const res = h.run(["v0.8.2"], { LH_FORCE_UPDATE: "1" });
			assert.equal(res.status, 1, res.combined);
			assert.match(res.combined, /PORT must be between 1 and 65535/);
			assert.ok(!h.readSystemctlLog().some((line) => line.startsWith("stop ")));
		} finally {
			h.cleanup();
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	it("27. rejects a symlinked LH_DATA_DIR before any stop", () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-update-c1-symlink-"));
		const realDataDir = path.join(root, "profile");
		const linkDataDir = path.join(root, "linked-profile");
		fs.mkdirSync(realDataDir, { recursive: true });
		fs.symlinkSync(realDataDir, linkDataDir, "dir");
		const h = createHarness({
			dataDir: realDataDir,
			currentBundle: { version: "0.8.2", meta: null },
			targetBundle: { version: "0.8.2", meta: { storageEngine: "sqlite", dbSchemaVersion: 1 } },
			envFileContent: `LH_DATA_DIR=${linkDataDir}\nPORT=3000\n`,
		});
		try {
			createSqliteDb(path.join(realDataDir, "learnharness.db"), 1);
			const res = h.run(["v0.8.2"], { LH_FORCE_UPDATE: "1" });
			assert.equal(res.status, 1, res.combined);
			assert.match(res.combined, /must not contain symlinks/);
			assert.ok(!h.readSystemctlLog().some((line) => line.startsWith("stop ")));
		} finally {
			h.cleanup();
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	it("28. rejects a running service whose environment differs from the EnvironmentFile", () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-update-c1-drift-"));
		const fileDataDir = path.join(root, "profile");
		const runningDataDir = path.join(root, "other-profile");
		fs.mkdirSync(fileDataDir, { recursive: true });
		fs.mkdirSync(runningDataDir, { recursive: true });
		const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
			env: { ...process.env, LH_DATA_DIR: runningDataDir, PORT: "3000" },
			stdio: "ignore",
		});
		const h = createHarness({
			dataDir: fileDataDir,
			currentBundle: { version: "0.8.2", meta: null },
			targetBundle: { version: "0.8.2", meta: { storageEngine: "sqlite", dbSchemaVersion: 1 } },
			envFileContent: `LH_DATA_DIR=${fileDataDir}\nPORT=3000\n`,
		});
		try {
			assert.ok(child.pid);
			const state = JSON.parse(fs.readFileSync(h.stateFile, "utf8")) as MockSystemctlConfig;
			state.showProperties = [
				"Environment=",
				`EnvironmentFiles=${h.envFile} (ignore_errors=no)`,
				"UnsetEnvironment=",
				"ActiveState=active",
				`MainPID=${child.pid}`,
			].join("\n");
			state.mainPid = child.pid;
			fs.writeFileSync(h.stateFile, JSON.stringify(state, null, 2));
			createSqliteDb(path.join(fileDataDir, "learnharness.db"), 1);
			const res = h.run(["v0.8.2"], { LH_FORCE_UPDATE: "1" });
			assert.equal(res.status, 1, res.combined);
			assert.match(res.combined, /does not match the single EnvironmentFile/);
			assert.match(res.combined, /Do not restart blindly/);
			assert.ok(!h.readSystemctlLog().some((line) => line.startsWith("stop ")));
		} finally {
			child.kill();
			h.cleanup();
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	it("29. accepts a running service whose environment matches the EnvironmentFile", () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-update-c1-match-"));
		const dataDir = path.join(root, "profile");
		fs.mkdirSync(dataDir, { recursive: true });
		const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
			env: { ...process.env, LH_DATA_DIR: dataDir, PORT: "3000" },
			stdio: "ignore",
		});
		const h = createHarness({
			dataDir,
			currentBundle: { version: "0.8.2", meta: null },
			targetBundle: { version: "0.8.2", meta: { storageEngine: "sqlite", dbSchemaVersion: 1 } },
			envFileContent: `LH_DATA_DIR=${dataDir}\nPORT=3000\n`,
		});
		try {
			assert.ok(child.pid);
			const state = JSON.parse(fs.readFileSync(h.stateFile, "utf8")) as MockSystemctlConfig;
			state.showProperties = [
				"Environment=",
				`EnvironmentFiles=${h.envFile} (ignore_errors=no)`,
				"UnsetEnvironment=",
				"ActiveState=active",
				`MainPID=${child.pid}`,
			].join("\n");
			state.mainPid = child.pid;
			fs.writeFileSync(h.stateFile, JSON.stringify(state, null, 2));
			createSqliteDb(path.join(dataDir, "learnharness.db"), 1);
			const res = h.run(["v0.8.2"], { LH_FORCE_UPDATE: "1" });
			assert.equal(res.status, 0, res.combined);
			assert.ok(h.readSystemctlLog().some((line) => line.startsWith("stop ")));
		} finally {
			child.kill();
			h.cleanup();
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	it("30. rejects PrivateNetwork=yes before any stop", () => {
		const h = createHarness({
			currentBundle: { version: "0.8.2", meta: null },
			targetBundle: { version: "0.8.2", meta: { storageEngine: "sqlite", dbSchemaVersion: 1 } },
		});
		try {
			const state = JSON.parse(fs.readFileSync(h.stateFile, "utf8")) as MockSystemctlConfig;
			state.showProperties = [
				"Environment=",
				`EnvironmentFiles=${h.envFile} (ignore_errors=no)`,
				"UnsetEnvironment=",
				"ActiveState=inactive",
				"MainPID=0",
				"PrivateNetwork=yes",
			].join("\n");
			fs.writeFileSync(h.stateFile, JSON.stringify(state, null, 2));
			createSqliteDb(path.join(h.dataDir, "learnharness.db"), 1);
			const res = h.run(["v0.8.2"], { LH_FORCE_UPDATE: "1" });
			assert.equal(res.status, 1, res.combined);
			assert.match(res.combined, /PrivateNetwork=yes\/NetworkNamespacePath=/);
			assert.ok(!h.readSystemctlLog().some((line) => line.startsWith("stop ")));
		} finally {
			h.cleanup();
		}
	});

	it("32. rejects a PORT with surrounding whitespace before any download or stop", () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-update-c1-portspace-"));
		const dataDir = path.join(root, "profile");
		fs.mkdirSync(dataDir, { recursive: true });
		const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
			env: { ...process.env, LH_DATA_DIR: dataDir, PORT: "3000" },
			stdio: "ignore",
		});
		const h = createHarness({
			dataDir,
			currentBundle: { version: "0.8.2", meta: null },
			targetBundle: { version: "0.8.2", meta: { storageEngine: "sqlite", dbSchemaVersion: 1 } },
			envFileContent: `LH_DATA_DIR=${dataDir}\nPORT=3000\n`,
			systemdRun: { probeEnv: [`LH_DATA_DIR=${dataDir}`, "PORT= 3000 "] },
		});
		try {
			assert.ok(child.pid);
			const state = JSON.parse(fs.readFileSync(h.stateFile, "utf8")) as MockSystemctlConfig;
			state.showProperties = [
				"Environment=",
				`EnvironmentFiles=${h.envFile} (ignore_errors=no)`,
				"UnsetEnvironment=",
				"ActiveState=active",
				`MainPID=${child.pid}`,
			].join("\n");
			state.mainPid = child.pid;
			fs.writeFileSync(h.stateFile, JSON.stringify(state, null, 2));
			createSqliteDb(path.join(dataDir, "learnharness.db"), 1);
			const res = h.run(["v0.8.2"], { LH_FORCE_UPDATE: "1" });
			assert.equal(res.status, 1, res.combined);
			assert.match(res.combined, /must define a numeric PORT/);
			assert.ok(!res.combined.includes("Downloading"));
			assert.ok(!h.readSystemctlLog().some((line) => line.startsWith("stop ")));
		} finally {
			child.kill();
			h.cleanup();
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	it("33. accepts identical raw PORT values with leading zeros (03000) on both sides", () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-update-c1-portzero-"));
		const dataDir = path.join(root, "profile");
		fs.mkdirSync(dataDir, { recursive: true });
		const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
			env: { ...process.env, LH_DATA_DIR: dataDir, PORT: "03000" },
			stdio: "ignore",
		});
		const h = createHarness({
			dataDir,
			currentBundle: { version: "0.8.2", meta: null },
			targetBundle: { version: "0.8.2", meta: { storageEngine: "sqlite", dbSchemaVersion: 1 } },
			envFileContent: `LH_DATA_DIR=${dataDir}\nPORT=03000\n`,
		});
		try {
			assert.ok(child.pid);
			const state = JSON.parse(fs.readFileSync(h.stateFile, "utf8")) as MockSystemctlConfig;
			state.showProperties = [
				"Environment=",
				`EnvironmentFiles=${h.envFile} (ignore_errors=no)`,
				"UnsetEnvironment=",
				"ActiveState=active",
				`MainPID=${child.pid}`,
			].join("\n");
			state.mainPid = child.pid;
			fs.writeFileSync(h.stateFile, JSON.stringify(state, null, 2));
			createSqliteDb(path.join(dataDir, "learnharness.db"), 1);
			const res = h.run(["v0.8.2"], { LH_FORCE_UPDATE: "1" });
			assert.equal(res.status, 0, res.combined);
			assert.ok(h.readCurlLog().some((line) => line.includes("127.0.0.1:3000/api/health")));
		} finally {
			child.kill();
			h.cleanup();
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	it("34. fails closed after stop when LH_DATA_DIR disappears, leaving both bundles untouched", () => {
		const h = createHarness({
			currentBundle: { version: "0.8.2", meta: null },
			targetBundle: { version: "0.8.2", meta: { storageEngine: "sqlite", dbSchemaVersion: 1 } },
			systemctl: { onStopRemoveDataDir: true },
		});
		try {
			const res = h.run(["v0.8.2"], { LH_FORCE_UPDATE: "1" });
			assert.equal(res.status, 1, res.combined);
			assert.match(res.combined, /DATA_DIR_UNREADABLE/);
			assert.ok(fs.existsSync(path.join(h.standaloneDir, "server.js")));
			assert.ok(!fs.existsSync(h.prevDir));
			assert.ok(!fs.existsSync(h.dataDir));
		} finally {
			h.cleanup();
		}
	});
});
