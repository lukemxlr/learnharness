#!/usr/bin/env bash
# LearnHarness Self-Hosted Linux x64 Server Updater
#
# Usage:
#   sudo bash /opt/learnharness/src/scripts/update-server.sh            # update to latest GitHub release
#   sudo bash /opt/learnharness/src/scripts/update-server.sh v0.9.0     # update to a specific release tag
#
# Safely downloads the prebuilt standalone bundle, verifies its structure,
# storage capability, and SQLite schema compatibility, swaps
# /opt/learnharness/standalone atomically, restarts learnharness.service,
# verifies /api/health, and performs a fail-closed rollback on failure.
# Never modifies /var/lib/learnharness/data or /etc/learnharness.

set -euo pipefail

REPO="${LH_GITHUB_REPO:-lukemxlr/learnharness}"
INSTALL_ROOT="${LH_INSTALL_ROOT:-/opt/learnharness}"
STANDALONE_DIR="${INSTALL_ROOT}/standalone"
STAGE_DIR="${INSTALL_ROOT}/standalone.new"
PREV_DIR="${INSTALL_ROOT}/standalone.prev"
SERVICE_NAME="${LH_SERVICE_NAME:-learnharness}"
SERVICE_USER="${LH_SERVICE_USER:-learnharness}"
UPDATE_LOCK_FILE="${LH_UPDATE_LOCK_FILE:-${INSTALL_ROOT}/.update-server.lock}"
HEALTH_TIMEOUT_SECONDS="${LH_HEALTH_TIMEOUT_SECONDS:-45}"
HEALTH_POLL_INTERVAL_SECONDS="${LH_HEALTH_POLL_INTERVAL_SECONDS:-1}"
STOP_TIMEOUT_SECONDS="${LH_STOP_TIMEOUT_SECONDS:-20}"
REQUESTED_TAG="${1:-}"

if [ "$(id -u)" -ne 0 ]; then
  echo "Please run as root (e.g. sudo bash $0 ${REQUESTED_TAG})." >&2
  exit 1
fi

for cmd in curl tar node systemctl systemd-run flock sha256sum; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "Required command not found: $cmd" >&2
    exit 1
  fi
done

if [ "${LH_DATA_DIR+x}" = "x" ]; then
  echo "ERROR: SYSTEMD_ENV_UNSUPPORTED — LH_DATA_DIR override is not supported for automatic updates; configure the single EnvironmentFile= instead." >&2
  exit 1
fi

if ! [[ "$HEALTH_TIMEOUT_SECONDS" =~ ^[1-9][0-9]*$ ]]; then
  echo "ERROR: Invalid LH_HEALTH_TIMEOUT_SECONDS (${HEALTH_TIMEOUT_SECONDS}); expected positive integer." >&2
  exit 1
fi

if ! [[ "$STOP_TIMEOUT_SECONDS" =~ ^[1-9][0-9]*$ ]]; then
  echo "ERROR: Invalid LH_STOP_TIMEOUT_SECONDS (${STOP_TIMEOUT_SECONDS}); expected positive integer." >&2
  exit 1
fi

if ! [[ "$HEALTH_POLL_INTERVAL_SECONDS" =~ ^([0-9]+(\.[0-9]+)?|\.[0-9]+)$ ]] || ! awk -v v="$HEALTH_POLL_INTERVAL_SECONDS" 'BEGIN { exit !(v > 0) }'; then
  echo "ERROR: Invalid LH_HEALTH_POLL_INTERVAL_SECONDS (${HEALTH_POLL_INTERVAL_SECONDS}); expected positive number." >&2
  exit 1
fi

# Acquire exclusive non-blocking updater lock before touching staging, downloads, or service state.
mkdir -p "$(dirname "$UPDATE_LOCK_FILE")"
exec 9>>"$UPDATE_LOCK_FILE"
if ! flock -n 9; then
  HOLDER_PID="$(cat "$UPDATE_LOCK_FILE" 2>/dev/null | tr -d '[:space:]' || true)"
  echo "ERROR: UPDATE_ALREADY_IN_PROGRESS — another update-server.sh instance holds ${UPDATE_LOCK_FILE}${HOLDER_PID:+ (pid ${HOLDER_PID})}." >&2
  exit 1
fi
printf '%s\n' "$$" >"$UPDATE_LOCK_FILE" 2>/dev/null || true

TMP_TAR=""
TMP_HEALTH=""
TMP_SHA=""
STAGE_OWNED=0

cleanup() {
  [ -n "$TMP_TAR" ] && rm -f "$TMP_TAR"
  [ -n "$TMP_HEALTH" ] && rm -f "$TMP_HEALTH"
  [ -n "$TMP_SHA" ] && rm -f "$TMP_SHA"
  if [ "$STAGE_OWNED" -eq 1 ]; then
    rm -rf "$STAGE_DIR" "${STAGE_DIR}.unwrapped"
  fi
}
trap cleanup EXIT

# Resolve the effective systemd environment for the supported single EnvironmentFile=.
# There is no LH_ENV_FILE/LH_DATA_DIR fallback: automatic updates require a live systemd unit.
resolve_systemd_env() {
  local show_output=""
  local show_ok="0"
  if show_output="$(systemctl show -p Environment,EnvironmentFiles,UnsetEnvironment,ActiveState,MainPID,PrivateNetwork,NetworkNamespacePath,BindPaths,BindReadOnlyPaths,RootDirectory,RootImage,MountImages,ExtensionImages,TemporaryFileSystem,PrivateTmp,ProtectHome "$SERVICE_NAME" 2>/dev/null)"; then
    show_ok="1"
  fi

  printf '%s' "$show_output" | node -e '
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const [showOk, serviceUser] = process.argv.slice(1);
const showRaw = fs.readFileSync(0, "utf8");

function fail(reason) {
  console.error("ERROR: DATA_DIR_UNRESOLVABLE — " + reason);
  process.exit(1);
}

function splitSystemdWords(input) {
  const words = [];
  let cur = "";
  let inToken = false;
  let quote = null;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quote === "\x27") {
      if (ch === "\x27") {
        quote = null;
      } else {
        cur += ch;
      }
      continue;
    }
    if (quote === "\"") {
      if (ch === "\"") {
        quote = null;
      } else if (ch === "\\" && i + 1 < input.length) {
        const next = input[++i];
        if (next === "n") cur += "\n";
        else if (next === "t") cur += "\t";
        else if (next === "r") cur += "\r";
        else cur += next;
      } else {
        cur += ch;
      }
      continue;
    }
    if (ch === " " || ch === "\t") {
      if (inToken) {
        words.push(cur);
        cur = "";
        inToken = false;
      }
      continue;
    }
    inToken = true;
    if (ch === "\"" || ch === "\x27") {
      quote = ch;
    } else if (ch === "\\" && i + 1 < input.length) {
      cur += input[++i];
    } else {
      cur += ch;
    }
  }
  if (quote !== null) fail("Unclosed quote in systemd property value.");
  if (inToken) words.push(cur);
  return words;
}

function parseEnvironmentFilesProp(propValue) {
  // `systemctl show -p EnvironmentFiles` emits one line per file as the literal
  // path plus a separate `(ignore_errors=...)` annotation. Do not shell-split or
  // unquote it: a literal quote/backslash/space must remain visible to the safe
  // path check and fail closed instead of silently becoming another path.
  let raw = propValue;
  let ignoreErrors = false;
  const annotated = raw.match(/^(.*) \(ignore_errors=(yes|no)\)$/);
  if (annotated) {
    raw = annotated[1];
    ignoreErrors = annotated[2] === "yes";
  }
  if (raw.startsWith("-")) {
    ignoreErrors = true;
    raw = raw.slice(1);
  }
  if (!raw) fail("Empty path in systemd EnvironmentFiles property.");
  return [{ filePath: raw, ignoreErrors }];
}

function hasEnvironmentFileGlob(value) {
  return value.includes("*") || value.includes("?") || value.includes("[");
}

// Ask systemd itself for the effective environment of the single supported
// EnvironmentFile=. The updater deliberately supports only one mandatory,
// literal path with a safe character set; globs, optional files and multiple
// files are rejected before any service stop or bundle swap.
function probeEnvironmentFile(filePath, user) {
  if (!user) fail("SYSTEMD_ENV_PROBE_FAILED — LH_SERVICE_USER is empty.");
  const unit = "lh-env-probe-" + process.pid + "-" + Math.random().toString(36).slice(2, 8);
  const args = [
    "--quiet",
    "--collect",
    "--unit=" + unit,
    "--wait",
    "--pipe",
    "--uid=" + user,
    // Neutralize manager/transient values for the two consumed keys. The
    // mandatory EnvironmentFile= overrides these empty assignments; if it does
    // not define LH_DATA_DIR, the probe returns an empty value and the updater
    // fails closed instead of silently accepting a manager DefaultEnvironment.
    "--property=Environment=LH_DATA_DIR=",
    "--property=Environment=PORT=",
    "--property=EnvironmentFile=" + filePath,
    "/usr/bin/env",
    "-0",
  ];
  const result = spawnSync("systemd-run", args, { encoding: "buffer", timeout: 15000 });
  if (result.error) {
    fail("SYSTEMD_ENV_PROBE_FAILED — cannot execute systemd-run: " + result.error.message);
  }
  if (result.status !== 0) {
    const stderr = result.stderr ? result.stderr.toString("utf8").trim() : "";
    fail("SYSTEMD_ENV_PROBE_FAILED — systemd-run exited " + String(result.status) + (stderr ? ": " + stderr : ""));
  }
  const env = new Map();
  const stdout = result.stdout ? result.stdout.toString("utf8") : "";
  for (const entry of stdout.split("\0")) {
    const eq = entry.indexOf("=");
    if (eq > 0) env.set(entry.slice(0, eq), entry.slice(eq + 1));
  }
  return env;
}

const envMap = new Map();
const props = new Map();
const serviceProps = new Map();
const mountProps = new Map();
if (showOk === "1" && showRaw.trim() !== "") {
  for (const line of showRaw.split(/\r?\n/)) {
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq);
    const val = line.slice(eq + 1);
    if (key === "Environment" || key === "EnvironmentFiles" || key === "UnsetEnvironment") {
      const list = props.get(key) || [];
      list.push(val);
      props.set(key, list);
    } else if (key === "ActiveState" || key === "MainPID" || key === "PrivateNetwork" || key === "NetworkNamespacePath") {
      serviceProps.set(key, val);
    } else if (
      key === "BindPaths" ||
      key === "BindReadOnlyPaths" ||
      key === "RootDirectory" ||
      key === "RootImage" ||
      key === "MountImages" ||
      key === "ExtensionImages" ||
      key === "TemporaryFileSystem" ||
      key === "PrivateTmp" ||
      key === "ProtectHome"
    ) {
      mountProps.set(key, val);
    }
  }
}

if (showOk !== "1" || showRaw.trim() === "") {
  fail("SYSTEMD_ENV_UNSUPPORTED — systemctl show is unavailable or empty; automatic updates require a live systemd unit.");
}
if (props.size === 0) {
  fail("SYSTEMD_ENV_UNSUPPORTED — systemctl show did not report a supported EnvironmentFile= configuration.");
}

{
  // Supported systemd subset: exactly one mandatory, literal EnvironmentFile=
  // with a safe path. Environment= and UnsetEnvironment= must not target the
  // two values consumed by the updater. Anything else fails closed before any
  // service stop or bundle swap with an explicit diagnosis.
  const consumed = new Set(["LH_DATA_DIR", "PORT"]);
  for (const envProp of props.get("Environment") || []) {
    for (const token of splitSystemdWords(envProp)) {
      const eq = token.indexOf("=");
      const key = eq > 0 ? token.slice(0, eq) : token;
      if (consumed.has(key)) {
        fail("SYSTEMD_ENV_UNSUPPORTED — Environment= must not set " + key + "; configure it in the single EnvironmentFile=.");
      }
    }
  }
  for (const unsetProp of props.get("UnsetEnvironment") || []) {
    for (const token of splitSystemdWords(unsetProp)) {
      const eq = token.indexOf("=");
      const key = eq > 0 ? token.slice(0, eq) : token;
      if (consumed.has(key)) {
        fail("SYSTEMD_ENV_UNSUPPORTED — UnsetEnvironment= must not target " + key + ".");
      }
    }
  }

  const fileSpecs = [];
  for (const filesProp of props.get("EnvironmentFiles") || []) {
    for (const spec of parseEnvironmentFilesProp(filesProp)) fileSpecs.push(spec);
  }
  if (fileSpecs.length !== 1) {
    fail("SYSTEMD_ENV_UNSUPPORTED — exactly one literal EnvironmentFile= is supported (found " + fileSpecs.length + ").");
  }
  const envSpec = fileSpecs[0];
  if (envSpec.ignoreErrors) {
    fail("SYSTEMD_ENV_UNSUPPORTED — optional EnvironmentFile= ('-') is not supported; make the file mandatory.");
  }
  if (hasEnvironmentFileGlob(envSpec.filePath)) {
    fail("SYSTEMD_ENV_UNSUPPORTED — glob patterns in EnvironmentFile= are not supported: " + envSpec.filePath);
  }
  if (!/^\/[A-Za-z0-9._\/-]+$/.test(envSpec.filePath)) {
    fail("SYSTEMD_ENV_UNSUPPORTED — EnvironmentFile= path contains unsupported characters: " + envSpec.filePath);
  }
  if (!fs.existsSync(envSpec.filePath)) {
    fail("Required systemd EnvironmentFile does not exist: " + envSpec.filePath);
  }
  const fileEnv = probeEnvironmentFile(envSpec.filePath, serviceUser);
  const probedDataDir = fileEnv.get("LH_DATA_DIR") || "";
  if (!probedDataDir) {
    fail("SYSTEMD_ENV_UNSUPPORTED — the supported EnvironmentFile= must define LH_DATA_DIR.");
  }
  envMap.set("LH_DATA_DIR", probedDataDir);
  const probedPort = fileEnv.get("PORT") || "";
  if (!/^[0-9]+$/.test(probedPort)) {
    fail("SYSTEMD_ENV_UNSUPPORTED — the supported EnvironmentFile= must define a numeric PORT.");
  }
  envMap.set("PORT", probedPort);

  const probedPortNumber = Number(probedPort);
  if (probedPortNumber < 1 || probedPortNumber > 65535) {
    fail("SYSTEMD_ENV_UNSUPPORTED — PORT must be between 1 and 65535: " + probedPort);
  }

  const activeState = (serviceProps.get("ActiveState") || "").trim().toLowerCase();
  if (!["active", "inactive", "failed"].includes(activeState)) {
    fail("SYSTEMD_ENV_UNSUPPORTED — service state '" + activeState + "' is not quiescent; automatic updates require active, inactive or failed.");
  }
  if (activeState === "active") {
    const mainPid = Number((serviceProps.get("MainPID") || "").trim());
    if (!Number.isInteger(mainPid) || mainPid <= 0) {
      fail("SYSTEMD_ENV_UNSUPPORTED — cannot verify the running service MainPID.");
    }
    let runningEnviron = "";
    try {
      runningEnviron = fs.readFileSync("/proc/" + mainPid + "/environ", "utf8");
    } catch (err) {
      fail("SYSTEMD_ENV_UNSUPPORTED — cannot read /proc/" + mainPid + "/environ: " + (err && err.message ? err.message : String(err)));
    }
    const running = new Map();
    for (const entry of runningEnviron.split("\0")) {
      const eq = entry.indexOf("=");
      if (eq > 0) running.set(entry.slice(0, eq), entry.slice(eq + 1));
    }
    const runningData = running.get("LH_DATA_DIR") || "";
    const runningPort = running.get("PORT") || "";
    if (runningData !== probedDataDir || runningPort !== probedPort) {
      fail("SYSTEMD_ENV_UNSUPPORTED — the running service environment does not match the single EnvironmentFile= (LH_DATA_DIR running=" + JSON.stringify(runningData) + " file=" + JSON.stringify(probedDataDir) + ", PORT running=" + JSON.stringify(runningPort) + " file=" + JSON.stringify(probedPort) + "). Do not restart blindly: verify whether the change was intended; restore the known configuration for an accidental change, or run an offline marker/PRAGMA user_version check before starting with an intentionally changed profile.");
    }
  }
}

const dataDir = envMap.get("LH_DATA_DIR") || "";
const source = "systemd";

if (!dataDir || !dataDir.startsWith("/") || /[\0\r\n\t]/.test(dataDir)) {
  fail("Effective LH_DATA_DIR is missing or not an absolute path (source=" + source + ", value=" + JSON.stringify(dataDir) + ").");
}
let canonicalDataDir = "";
try {
  canonicalDataDir = path.resolve(dataDir);
} catch (err) {
  fail("SYSTEMD_ENV_UNSUPPORTED — cannot canonicalize LH_DATA_DIR: " + (err && err.message ? err.message : String(err)));
}
if (canonicalDataDir !== dataDir) {
  fail("SYSTEMD_ENV_UNSUPPORTED — LH_DATA_DIR must be canonical (no '.' or '..' segments): " + JSON.stringify(dataDir));
}
let dataStat;
try {
  dataStat = fs.statSync(dataDir);
} catch (err) {
  fail("SYSTEMD_ENV_UNSUPPORTED — LH_DATA_DIR must exist and be readable: " + (err && err.message ? err.message : String(err)));
}
if (!dataStat.isDirectory()) {
  fail("SYSTEMD_ENV_UNSUPPORTED — LH_DATA_DIR is not a directory: " + dataDir);
}
let realDataDir = "";
try {
  realDataDir = fs.realpathSync(dataDir);
} catch (err) {
  fail("SYSTEMD_ENV_UNSUPPORTED — cannot resolve LH_DATA_DIR: " + (err && err.message ? err.message : String(err)));
}
if (realDataDir !== dataDir) {
  fail("SYSTEMD_ENV_UNSUPPORTED — LH_DATA_DIR must not contain symlinks: " + JSON.stringify(dataDir));
}
const mountRedirect = ["BindPaths", "BindReadOnlyPaths", "RootImage", "RootDirectory", "MountImages", "ExtensionImages", "TemporaryFileSystem"].find((key) => {
  const value = (mountProps.get(key) || "").trim();
  if (!value) return false;
  if (key === "RootDirectory" && value === "/") return false;
  return true;
});
if (mountRedirect) {
  fail("SYSTEMD_ENV_UNSUPPORTED — service-specific mount namespace property " + mountRedirect + " is not supported for automatic updates.");
}
const privateNetwork = (serviceProps.get("PrivateNetwork") || "").trim().toLowerCase();
const networkNamespace = (serviceProps.get("NetworkNamespacePath") || "").trim();
if (privateNetwork === "yes" || privateNetwork === "true" || networkNamespace) {
  fail("SYSTEMD_ENV_UNSUPPORTED — PrivateNetwork=yes/NetworkNamespacePath= is not supported; the health check cannot be bound to the service network.");
}
const privateTmp = (mountProps.get("PrivateTmp") || "").trim().toLowerCase();
if (
  (privateTmp === "yes" || privateTmp === "true") &&
  (dataDir === "/tmp" || dataDir.startsWith("/tmp/") || dataDir === "/var/tmp" || dataDir.startsWith("/var/tmp/"))
) {
  fail("SYSTEMD_ENV_UNSUPPORTED — PrivateTmp= with LH_DATA_DIR under /tmp is not supported.");
}
const protectHome = (mountProps.get("ProtectHome") || "").trim().toLowerCase();
if (
  protectHome &&
  protectHome !== "no" &&
  protectHome !== "false" &&
  (dataDir === "/home" ||
    dataDir.startsWith("/home/") ||
    dataDir === "/root" ||
    dataDir.startsWith("/root/") ||
    dataDir === "/run/user" ||
    dataDir.startsWith("/run/user/"))
) {
  fail("SYSTEMD_ENV_UNSUPPORTED — ProtectHome= with LH_DATA_DIR under " + dataDir + " is not supported.");
}
if (/%[a-zA-Z%]|\$[A-Za-z_{]/.test(dataDir)) {
  fail("Effective LH_DATA_DIR contains unexpanded specifier or variable (" + dataDir + ").");
}

let port = "3000";
const rawPort = envMap.get("PORT") || "";
if (/^[0-9]+$/.test(rawPort)) {
  const num = Number(rawPort);
  if (num >= 1 && num <= 65535) port = String(num);
}

process.stdout.write(dataDir + "\t" + port + "\t" + source + "\n");
' -- "$show_ok" "$SERVICE_USER"
}

# Classify a bundle directory into: capability (sqlite|legacy-json|unknown), schemaVersion (int|unknown|0), packageVersion.
classify_bundle() {
  local dir="$1"
  node -e '
const fs = require("node:fs");
const path = require("node:path");
const dir = process.argv[1];

let pkgVersion = "unknown";
const pkgPath = path.join(dir, "package.json");
if (fs.existsSync(pkgPath)) {
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
    if (pkg && typeof pkg.version === "string" && pkg.version.trim() !== "") {
      pkgVersion = pkg.version.trim();
    }
  } catch {
    pkgVersion = "unknown";
  }
}

const metaPath = path.join(dir, "lh-bundle-meta.json");
if (fs.existsSync(metaPath)) {
  try {
    const meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
    if (
      meta &&
      typeof meta === "object" &&
      !Array.isArray(meta) &&
      meta.storageEngine === "sqlite" &&
      Number.isInteger(meta.dbSchemaVersion) &&
      meta.dbSchemaVersion >= 1
    ) {
      process.stdout.write("sqlite\t" + meta.dbSchemaVersion + "\t" + pkgVersion + "\n");
      process.exit(0);
    }
  } catch {
    // fall through to fail-closed unknown
  }
  process.stdout.write("unknown\t0\t" + pkgVersion + "\n");
  process.exit(0);
}

const m = /^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(pkgVersion);
if (m) {
  const major = Number(m[1]);
  const minor = Number(m[2]);
  if (major > 0 || (major === 0 && minor >= 9)) {
    process.stdout.write("sqlite\tunknown\t" + pkgVersion + "\n");
    process.exit(0);
  }
  process.stdout.write("legacy-json\t0\t" + pkgVersion + "\n");
  process.exit(0);
}

process.stdout.write("unknown\t0\t" + pkgVersion + "\n");
' -- "$dir"
}

# Inspect LH_DATA_DIR for SQLite/migration/recovery/lock markers and actual PRAGMA user_version compatibility
# without ever writing to or mutating LH_DATA_DIR.
inspect_data_dir_compat() {
  local data_dir="$1"
  local bundle_cap="$2"
  local bundle_schema="$3"
  local mode="$4" # upgrade | rollback

  node -e '
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { DatabaseSync } = require("node:sqlite");

const [dataDir, bundleCap, bundleSchema, mode] = process.argv.slice(1);
const MARKER_RE = /^(?:learnharness\.db(?:-(?:wal|shm|journal)|\.migrating.*)?|\.profile\.lock|\.migrating.*|\.restore-(?:rollback|stage)-.*|\.restore-committed|\.replace-journal\.json)$/;
const unreadableCode = mode === "rollback" ? "ROLLBACK_DATA_DIR_UNREADABLE" : mode === "current" ? "CURRENT_DATA_DIR_UNREADABLE" : "DATA_DIR_UNREADABLE";

function failUnreadable(reason) {
  console.error("ERROR: " + unreadableCode + " — " + reason);
  process.exit(1);
}

function readUserVersion(target, openOpts) {
  const db = openOpts ? new DatabaseSync(target, openOpts) : new DatabaseSync(target);
  try {
    const row = db.prepare("PRAGMA user_version").get();
    return Number(row && row.user_version);
  } finally {
    db.close();
  }
}

let stat;
try {
  stat = fs.statSync(dataDir);
} catch (err) {
  failUnreadable("cannot stat " + dataDir + ": " + (err && err.message ? err.message : String(err)));
}

if (!stat.isDirectory()) {
  failUnreadable("LH_DATA_DIR is not a directory: " + dataDir);
}

let entries;
try {
  entries = fs.readdirSync(dataDir);
} catch (err) {
  failUnreadable("cannot read " + dataDir + ": " + (err && err.message ? err.message : String(err)));
}

const markers = entries.filter((name) => MARKER_RE.test(name)).sort();
if (markers.length === 0) {
  process.exit(0);
}

if (bundleCap !== "sqlite") {
  const code = mode === "rollback" ? "SQLITE_PUBLISHED_ROLLBACK_BLOCKED" : mode === "current" ? "SQLITE_CURRENT_BUNDLE_BLOCKED" : "SQLITE_DOWNGRADE_BLOCKED";
  console.error(
    "ERROR: " + code + " — profile data directory (" + dataDir + ") contains SQLite/migration/recovery/lock markers [" +
    markers.join(", ") + "] which are incompatible with bundle capability \"" + bundleCap + "\"."
  );
  console.error("See docs/setup-and-operation.md (§6.3 / §6.4) before taking any manual recovery action.");
  process.exit(1);
}

const dbPath = path.join(dataDir, "learnharness.db");
let dbEntry = null;
try {
  dbEntry = fs.lstatSync(dbPath);
} catch (err) {
  if (!err || err.code !== "ENOENT") {
    failUnreadable("cannot stat " + dbPath + ": " + (err && err.message ? err.message : String(err)));
  }
}
if (dbEntry) {
  let dbUserVersion = null;
  let tmpDir = null;
  let schemaProbeError = null;
  try {
    const dbStat = fs.statSync(dbPath);
    if (!dbStat.isFile()) {
      throw new Error("learnharness.db is not a regular file");
    }
    const walPath = dbPath + "-wal";
    const journalPath = dbPath + "-journal";
    const hasNonEmptyWal = fs.existsSync(walPath) && fs.statSync(walPath).size > 0;
    const hasNonEmptyJournal = fs.existsSync(journalPath) && fs.statSync(journalPath).size > 0;
    if (hasNonEmptyWal || hasNonEmptyJournal) {
      // Copy main DB + active WAL/rollback journal into a private temp dir so SQLite replays/rolls back without touching LH_DATA_DIR.
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-schema-probe-"));
      const tmpDb = path.join(tmpDir, "learnharness.db");
      fs.copyFileSync(dbPath, tmpDb);
      if (hasNonEmptyWal) fs.copyFileSync(walPath, tmpDb + "-wal");
      if (hasNonEmptyJournal) fs.copyFileSync(journalPath, tmpDb + "-journal");
      dbUserVersion = readUserVersion(tmpDb);
    } else {
      dbUserVersion = readUserVersion(pathToFileURL(dbPath).href + "?immutable=1", { readOnly: true });
    }
    if (!Number.isInteger(dbUserVersion) || dbUserVersion < 0) {
      throw new Error("Invalid PRAGMA user_version: " + String(dbUserVersion));
    }
  } catch (err) {
    schemaProbeError = err;
  } finally {
    if (tmpDir) {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
    }
  }

  if (schemaProbeError) {
    console.error(
      "ERROR: SQLITE_SCHEMA_UNREADABLE — failed to verify PRAGMA user_version of " + dbPath + ": " +
      (schemaProbeError && schemaProbeError.message ? schemaProbeError.message : String(schemaProbeError))
    );
    console.error("Refusing to proceed fail-closed. See docs/setup-and-operation.md (§6.3 / §6.4).");
    process.exit(1);
  }

  const maxSupported = bundleSchema === "unknown" ? 1 : Number(bundleSchema);
  if (!Number.isInteger(maxSupported) || maxSupported < 1 || dbUserVersion > maxSupported) {
    const code = mode === "rollback" ? "SQLITE_SCHEMA_ROLLBACK_BLOCKED" : mode === "current" ? "SQLITE_SCHEMA_CURRENT_INCOMPATIBLE" : "SQLITE_SCHEMA_INCOMPATIBLE";
    const bundleLabel = mode === "rollback" ? "previous" : mode === "current" ? "current" : "target";
    console.error(
      "ERROR: " + code + " — learnharness.db has PRAGMA user_version=" + dbUserVersion +
      ", but the " + bundleLabel +
      " bundle only supports dbSchemaVersion=" + bundleSchema + " (max " + maxSupported + ")."
    );
    console.error("See docs/setup-and-operation.md (§6.3 / §6.4).");
    process.exit(1);
  }
}

process.exit(0);
' -- "$data_dir" "$bundle_cap" "$bundle_schema" "$mode"
}

# Stop the systemd service and verify it is completely inactive with no live MainPID.
stop_service_and_verify() {
  local stop_rc=0
  systemctl stop "$SERVICE_NAME" || stop_rc=$?

  local deadline_ms=""
  deadline_ms="$(node -e "console.log(Date.now() + Number(process.argv[1]) * 1000)" -- "$STOP_TIMEOUT_SECONDS" 2>/dev/null || true)"
  if ! [[ "$deadline_ms" =~ ^[0-9]+$ ]]; then
    echo "ERROR: Failed to compute stop verification deadline." >&2
    return 1
  fi

  while true; do
    local is_active_rc=0
    systemctl is-active --quiet "$SERVICE_NAME" 2>/dev/null || is_active_rc=$?
    local is_active=0
    # systemd returns 0=active, 3=inactive/failed. Every other result is an
    # unverified state and must fail closed, even if `systemctl stop` exited 0.
    if [ "$is_active_rc" -eq 0 ]; then
      is_active=1
    elif [ "$is_active_rc" -ne 3 ]; then
      echo "ERROR: systemctl is-active failed for ${SERVICE_NAME} (stop_rc=${stop_rc}, is_active_rc=${is_active_rc}); stop cannot be verified." >&2
      return 1
    fi

    local show_pid_rc=0
    local main_pid=""
    main_pid="$(systemctl show -p MainPID --value "$SERVICE_NAME" 2>/dev/null)" || show_pid_rc=$?
    main_pid="$(printf '%s' "$main_pid" | tr -d '[:space:]')"
    if [ "$show_pid_rc" -ne 0 ]; then
      echo "ERROR: systemctl show MainPID failed for ${SERVICE_NAME} (stop_rc=${stop_rc}, show_pid_rc=${show_pid_rc}); stop cannot be verified." >&2
      return 1
    fi
    if ! [[ "$main_pid" =~ ^(0|[1-9][0-9]*)$ ]]; then
      echo "ERROR: systemctl show MainPID returned an invalid value for ${SERVICE_NAME} (${main_pid}); stop cannot be verified." >&2
      return 1
    fi

    local pid_alive=0
    if [[ "$main_pid" =~ ^[1-9][0-9]*$ ]]; then
      if kill -0 "$main_pid" 2>/dev/null; then
        pid_alive=1
      fi
    fi

    if [ "$stop_rc" -eq 0 ] && [ "$is_active" -eq 0 ] && [ "$pid_alive" -eq 0 ]; then
      return 0
    fi

    local now_ms=""
    now_ms="$(node -e "console.log(Date.now())" 2>/dev/null || true)"
    if ! [[ "$now_ms" =~ ^[0-9]+$ ]] || [ "$now_ms" -ge "$deadline_ms" ]; then
      echo "ERROR: Service ${SERVICE_NAME} did not stop cleanly within ${STOP_TIMEOUT_SECONDS}s (stop_rc=${stop_rc}, active=${is_active}, main_pid=${main_pid:-0}, pid_alive=${pid_alive})." >&2
      return 1
    fi
    sleep 0.2
  done
}

# Poll /api/health with differentiated handling:
#   200 { ok: true }           -> returns 0 (healthy)
#   503 { retryable: true }    -> keeps polling until LH_HEALTH_TIMEOUT_SECONDS
#   503 { retryable: false }   -> fail-fast immediately (returns 2) with diagnostics + §6.4 link
#   timeout / other error      -> returns 1
wait_for_health() {
  local phase="$1"
  local deadline_ms=""
  deadline_ms="$(node -e "console.log(Date.now() + Number(process.argv[1]) * 1000)" -- "$HEALTH_TIMEOUT_SECONDS" 2>/dev/null || true)"
  if ! [[ "$deadline_ms" =~ ^[0-9]+$ ]]; then
    echo "ERROR: Failed to compute health polling deadline." >&2
    return 1
  fi

  while true; do
    local http_code="000"
    : >"$TMP_HEALTH"
    if http_code="$(curl -sS --max-time 5 -o "$TMP_HEALTH" -w '%{http_code}' "$HEALTH_URL" 2>/dev/null)"; then
      :
    else
      http_code="000"
    fi

    local verdict=""
    verdict="$(node -e '
const fs = require("node:fs");
const [httpCode, bodyFile] = process.argv.slice(1);
let body = null;
try {
  const raw = fs.readFileSync(bodyFile, "utf8").trim();
  if (raw) body = JSON.parse(raw);
} catch {
  body = null;
}

if (httpCode === "200" && body && body.ok === true) {
  process.stdout.write("HEALTHY\n");
  process.exit(0);
}
if (httpCode === "503" && body && typeof body === "object") {
  if (body.retryable === true) {
    process.stdout.write("RETRYABLE\t" + (body.code || "BOOT_IN_PROGRESS") + "\n");
    process.exit(0);
  }
  if (body.retryable === false) {
    process.stdout.write(
      "FAIL_FAST\t" +
      String(body.code || "UNKNOWN").replace(/[\t\r\n]/g, " ") + "\t" +
      String(body.error || "Non-retryable health failure").replace(/[\t\r\n]/g, " ") + "\t" +
      String(body.lockPath || "").replace(/[\t\r\n]/g, " ") + "\n"
    );
    process.exit(0);
  }
}
process.stdout.write("WAIT\t" + httpCode + "\n");
' -- "$http_code" "$TMP_HEALTH" 2>/dev/null || true)"

    local status_kind="${verdict%%$'\t'*}"
    if [ "$status_kind" = "HEALTHY" ]; then
      return 0
    fi
    if [ "$status_kind" = "FAIL_FAST" ]; then
      IFS=$'\t' read -r _ ff_code ff_error ff_lock_path <<< "$verdict"
      echo "ERROR: Health check (${phase}) failed non-retryably: code=${ff_code}, error=${ff_error}${ff_lock_path:+, lockPath=${ff_lock_path}}." >&2
      echo "See docs/setup-and-operation.md (§6.4 Offline Recovery) for recovery guidance." >&2
      return 2
    fi

    local now_ms=""
    now_ms="$(node -e "console.log(Date.now())" 2>/dev/null || true)"
    if ! [[ "$now_ms" =~ ^[0-9]+$ ]] || [ "$now_ms" -ge "$deadline_ms" ]; then
      echo "ERROR: Health check (${phase}) timed out after ${HEALTH_TIMEOUT_SECONDS}s (last status=${http_code})." >&2
      return 1
    fi
    sleep "$HEALTH_POLL_INTERVAL_SECONDS"
  done
}

# Resolve effective systemd LH_DATA_DIR and PORT up front (fail-closed if unresolvable).
RESOLVED_ENV="$(resolve_systemd_env)"
IFS=$'\t' read -r EFFECTIVE_DATA_DIR DETECTED_PORT DATA_DIR_SOURCE <<< "$RESOLVED_ENV"
HEALTH_URL="${LH_HEALTH_URL:-http://127.0.0.1:${DETECTED_PORT}/api/health}"

CURRENT_CAPABILITY="unknown"
CURRENT_SCHEMA_VERSION="0"
CURRENT_VERSION="unknown"
if [ -d "$STANDALONE_DIR" ]; then
  IFS=$'\t' read -r CURRENT_CAPABILITY CURRENT_SCHEMA_VERSION CURRENT_VERSION <<< "$(classify_bundle "$STANDALONE_DIR")"
fi

if [ -n "$REQUESTED_TAG" ]; then
  TAG="v${REQUESTED_TAG#v}"
else
  echo "Checking latest LearnHarness release from github.com/${REPO}..."
  TAG="$(curl -fsSL -H 'Accept: application/vnd.github+json' "https://api.github.com/repos/${REPO}/releases/latest" \
    | node -e "const d = JSON.parse(require('fs').readFileSync(0,'utf8')); if (!d.tag_name) process.exit(1); console.log(d.tag_name);")"
fi

if ! [[ "$TAG" =~ ^v[0-9A-Za-z._-]+$ ]]; then
  echo "ERROR: Invalid release tag (${TAG}); expected format like v0.9.0." >&2
  exit 1
fi

VERSION="${TAG#v}"
TARBALL_NAME="LearnHarness-${VERSION}-server-linux-x64.tar.gz"
DOWNLOAD_URL="https://github.com/${REPO}/releases/download/${TAG}/${TARBALL_NAME}"
TMP_TAR="$(mktemp "/tmp/learnharness-${VERSION}-XXXXXX.tar.gz")"
TMP_HEALTH="$(mktemp "/tmp/learnharness-health-XXXXXX.json")"

echo "Current server version: ${CURRENT_VERSION} (capability=${CURRENT_CAPABILITY}, dbSchema=${CURRENT_SCHEMA_VERSION})"
echo "Target release:         ${TAG} (${TARBALL_NAME})"
echo "Effective LH_DATA_DIR:  ${EFFECTIVE_DATA_DIR} (source=${DATA_DIR_SOURCE})"

echo "Downloading ${DOWNLOAD_URL}..."
curl -fL --retry 3 -o "$TMP_TAR" "$DOWNLOAD_URL"

SHA_URL="${DOWNLOAD_URL}.sha256"
TMP_SHA="$(mktemp "/tmp/learnharness-${VERSION}-XXXXXX.sha256")"
if curl -fsSL --retry 2 -o "$TMP_SHA" "$SHA_URL" 2>/dev/null; then
  EXPECTED_SHA="$(awk '{print $1}' "$TMP_SHA" | tr -d '[:space:]')"
  ACTUAL_SHA="$(sha256sum "$TMP_TAR" | awk '{print $1}')"
  rm -f "$TMP_SHA"
  TMP_SHA=""
  if [ -z "$EXPECTED_SHA" ] || [ "$EXPECTED_SHA" != "$ACTUAL_SHA" ]; then
    echo "ERROR: SHA-256 checksum mismatch for ${TARBALL_NAME}! Expected ${EXPECTED_SHA}, got ${ACTUAL_SHA}." >&2
    exit 1
  fi
  echo "Verified SHA-256 checksum (${ACTUAL_SHA})."
else
  rm -f "$TMP_SHA"
  TMP_SHA=""
  if [ "${LH_REQUIRE_SHA256:-0}" = "1" ]; then
    echo "ERROR: Required checksum file ${SHA_URL} not available. Aborting." >&2
    exit 1
  fi
  echo "Note: No .sha256 sidecar found at ${SHA_URL}; continuing with bundle structure checks."
fi

echo "Extracting and verifying bundle..."
STAGE_OWNED=1
rm -rf "$STAGE_DIR" "${STAGE_DIR}.unwrapped"
mkdir -p "$STAGE_DIR"
tar -xzf "$TMP_TAR" -C "$STAGE_DIR"

if [ ! -f "${STAGE_DIR}/server.js" ]; then
  FOUND_SERVER="$(find "$STAGE_DIR" -maxdepth 2 -name server.js -print -quit)"
  if [ -z "$FOUND_SERVER" ]; then
    echo "ERROR: Downloaded archive does not contain server.js. Aborting without changes." >&2
    exit 1
  fi
  SUBDIR="$(dirname "$FOUND_SERVER")"
  mv "$SUBDIR" "${STAGE_DIR}.unwrapped"
  rm -rf "$STAGE_DIR"
  mv "${STAGE_DIR}.unwrapped" "$STAGE_DIR"
fi

IFS=$'\t' read -r TARGET_CAPABILITY TARGET_SCHEMA_VERSION STAGED_VERSION <<< "$(classify_bundle "$STAGE_DIR")"
if [ "$STAGED_VERSION" != "$VERSION" ]; then
  echo "ERROR: Archive package.json version (${STAGED_VERSION}) does not match target (${VERSION}). Aborting." >&2
  exit 1
fi
echo "Staged bundle:          ${STAGED_VERSION} (capability=${TARGET_CAPABILITY}, dbSchema=${TARGET_SCHEMA_VERSION})"

if [ "$CURRENT_VERSION" = "$VERSION" ] \
  && [ "$CURRENT_CAPABILITY" = "$TARGET_CAPABILITY" ] \
  && [ "$CURRENT_SCHEMA_VERSION" = "$TARGET_SCHEMA_VERSION" ] \
  && [ "${LH_FORCE_UPDATE:-0}" != "1" ]; then
  echo "Server is already on version ${VERSION} (capability=${CURRENT_CAPABILITY}, dbSchema=${CURRENT_SCHEMA_VERSION}). Set LH_FORCE_UPDATE=1 to reinstall."
  exit 0
fi

# Pre-upgrade downgrade & SQLite schema compatibility guard (before stopping service or mutating anything).
inspect_data_dir_compat "$EFFECTIVE_DATA_DIR" "$TARGET_CAPABILITY" "$TARGET_SCHEMA_VERSION" "upgrade"

chown -R "${SERVICE_USER}:${SERVICE_USER}" "$STAGE_DIR"

PREV_CAPABILITY="$CURRENT_CAPABILITY"
PREV_SCHEMA_VERSION="$CURRENT_SCHEMA_VERSION"

rollback() {
  local reason="${1:-Upgrade health check failed}"
  echo "${reason} — initiating fail-closed rollback to previous version (${CURRENT_VERSION}, capability=${PREV_CAPABILITY})..." >&2

  # Step 1: Stop service completely and verify no active unit or live MainPID remains.
  if ! stop_service_and_verify; then
    echo "ERROR: ROLLBACK_STOP_FAILED — refusing to modify ${STANDALONE_DIR} or ${PREV_DIR} while ${SERVICE_NAME} may still be running." >&2
    echo "Inspect service state with: systemctl status ${SERVICE_NAME} && journalctl -u ${SERVICE_NAME} -n 80 --no-pager" >&2
    exit 1
  fi

  # Step 2: Final marker & SQLite schema compatibility check AFTER confirmed service stop.
  if ! inspect_data_dir_compat "$EFFECTIVE_DATA_DIR" "$PREV_CAPABILITY" "$PREV_SCHEMA_VERSION" "rollback"; then
    echo "Rollback blocked. Service ${SERVICE_NAME} remains stopped and ${PREV_DIR} is untouched." >&2
    exit 1
  fi

  # Step 3: Verify previous bundle exists before touching current standalone directory.
  if [ ! -d "$PREV_DIR" ]; then
    echo "ERROR: ROLLBACK_PREV_MISSING — ${PREV_DIR} does not exist; leaving ${STANDALONE_DIR} untouched and service stopped." >&2
    exit 1
  fi

  # Step 4: Safe directory swap (move failed bundle aside before promoting PREV_DIR).
  local failed_dir="${INSTALL_ROOT}/standalone.failed.$$"
  rm -rf "$failed_dir"
  if [ -d "$STANDALONE_DIR" ]; then
    if ! mv "$STANDALONE_DIR" "$failed_dir"; then
      echo "ERROR: ROLLBACK_SWAP_FAILED — failed to move ${STANDALONE_DIR} aside; leaving service stopped." >&2
      exit 1
    fi
  fi
  if ! mv "$PREV_DIR" "$STANDALONE_DIR"; then
    if [ -d "$failed_dir" ] && [ ! -e "$STANDALONE_DIR" ]; then
      mv "$failed_dir" "$STANDALONE_DIR" 2>/dev/null || true
    fi
    echo "ERROR: ROLLBACK_SWAP_FAILED — failed to restore ${PREV_DIR} to ${STANDALONE_DIR}; leaving service stopped." >&2
    exit 1
  fi
  rm -rf "$failed_dir"

  # Step 5: Start previous service and verify genuine readiness (is-active + /api/health 200 { ok: true }).
  if ! systemctl start "$SERVICE_NAME"; then
    echo "ERROR: ROLLBACK_START_FAILED — restored ${CURRENT_VERSION} files, but systemctl start ${SERVICE_NAME} failed." >&2
    echo "Inspect logs with: journalctl -u ${SERVICE_NAME} -n 80 --no-pager" >&2
    exit 1
  fi

  if wait_for_health "rollback" && systemctl is-active --quiet "$SERVICE_NAME"; then
    echo "Rollback succeeded and previous version (${CURRENT_VERSION}) is healthy, but the upgrade to ${VERSION} failed." >&2
    echo "Inspect logs with: journalctl -u ${SERVICE_NAME} -n 80 --no-pager" >&2
    exit 1
  fi

  echo "ERROR: ROLLBACK_HEALTH_FAILED — restored ${CURRENT_VERSION}, but ${SERVICE_NAME} is NOT healthy." >&2
  echo "Inspect logs with: journalctl -u ${SERVICE_NAME} -n 80 --no-pager" >&2
  exit 1
}

echo "Swapping ${STANDALONE_DIR} atomically and restarting ${SERVICE_NAME}..."
if ! stop_service_and_verify; then
  echo "ERROR: Failed to stop ${SERVICE_NAME} cleanly before bundle swap. Aborting without changes." >&2
  exit 1
fi

# The pre-upgrade guard ran before the stop. Re-check the now-quiescent profile
# immediately before the swap: a still-running SQLite service could have
# published learnharness.db or advanced its schema in the meantime.
if ! inspect_data_dir_compat "$EFFECTIVE_DATA_DIR" "$TARGET_CAPABILITY" "$TARGET_SCHEMA_VERSION" "upgrade"; then
  echo "ERROR: Target compatibility changed while stopping ${SERVICE_NAME}; aborting without swap." >&2
  if [ "$CURRENT_CAPABILITY" = "sqlite" ]; then
    if inspect_data_dir_compat "$EFFECTIVE_DATA_DIR" "$CURRENT_CAPABILITY" "$CURRENT_SCHEMA_VERSION" "current"; then
      if systemctl start "$SERVICE_NAME"; then
        wait_for_health "post-stop-guard" || true
      else
        echo "ERROR: Failed to restart the still-compatible current service; inspect systemctl status ${SERVICE_NAME}." >&2
      fi
    else
      echo "ERROR: Current SQLite bundle ${CURRENT_VERSION} (dbSchema=${CURRENT_SCHEMA_VERSION}) is incompatible with the profile published during stop; leaving ${SERVICE_NAME} stopped for offline recovery." >&2
    fi
  else
    echo "ERROR: Current capability is ${CURRENT_CAPABILITY}; leaving ${SERVICE_NAME} stopped for offline recovery." >&2
  fi
  exit 1
fi

rm -rf "$PREV_DIR"
if [ -d "$STANDALONE_DIR" ]; then
  mv "$STANDALONE_DIR" "$PREV_DIR"
fi
if ! mv "$STAGE_DIR" "$STANDALONE_DIR"; then
  rollback "Failed to move staged bundle into ${STANDALONE_DIR}"
fi
STAGE_OWNED=0

if ! systemctl start "$SERVICE_NAME"; then
  rollback "systemctl start ${SERVICE_NAME} failed after swap"
fi

echo "Waiting for ${HEALTH_URL} (timeout ${HEALTH_TIMEOUT_SECONDS}s)..."
HEALTH_RC=0
wait_for_health "upgrade" || HEALTH_RC=$?

if [ "$HEALTH_RC" -ne 0 ] || ! systemctl is-active --quiet "$SERVICE_NAME"; then
  rollback "Upgrade health check failed (rc=${HEALTH_RC})"
fi

rm -rf "$PREV_DIR"

# Skip syncing origin/main on prerelease tags so /opt/learnharness/src is not pulled to an older stable main.
if [ -d "${INSTALL_ROOT}/src/.git" ] && [[ "$VERSION" != *-* ]]; then
  git -C "${INSTALL_ROOT}/src" fetch --quiet origin main 2>/dev/null || true
  git -C "${INSTALL_ROOT}/src" pull --ff-only --quiet origin main 2>/dev/null || true
fi

echo "LearnHarness server updated cleanly: ${CURRENT_VERSION} (${CURRENT_CAPABILITY}) -> ${VERSION} (${TARGET_CAPABILITY}) (health OK)."
