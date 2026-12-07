import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { after, afterEach, describe, it } from "node:test";

// Isolated profile root BEFORE importing ANY config-loading server/store module.
const ISOLATED_STORE_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "lh-m0-07-t6-"));
const ISOLATED_DATA_DIR = path.join(ISOLATED_STORE_ROOT, "data");
const ISOLATED_AUTH_FILE = path.join(ISOLATED_STORE_ROOT, "auth.json");
fs.mkdirSync(ISOLATED_DATA_DIR, { recursive: true });
fs.writeFileSync(ISOLATED_AUTH_FILE, "{}\n", "utf8");

const priorEnv = {
	LH_DATA_DIR: process.env.LH_DATA_DIR,
	LH_AUTH_FILE: process.env.LH_AUTH_FILE,
};
process.env.LH_DATA_DIR = ISOLATED_DATA_DIR;
process.env.LH_AUTH_FILE = ISOLATED_AUTH_FILE;

const {
	LegacyMigrationGuardError,
	assertLegacyProfileDirCompatible,
	assertNoProfileLockReadOnly,
	exportProfile,
	importProfile,
	planProfileImport,
} = await import("../src/server/migration.ts");
const {
	PROFILE_LOCK_FILENAME,
	ProfileLockError,
	acquireProfileOwnerLock,
	releaseAllProfileLocks,
} = await import("../src/store/sqlite/profile-lock.ts");
const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { closeAllAppDbs } = await import("../src/store/sqlite/db.ts");
const { stores } = await import("../src/server/stores.ts");
const { createExtractionPipeline } = await import("../src/agent/subagents/extraction.ts");
const { runBackfillGraph } = await import("../scripts/backfill-graph.ts");

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const LEGACY_FIXTURE = path.join(REPO_ROOT, "tests", "fixtures", "synthetic-profile", "legacy-windows");
const CLI_PATH = path.join(REPO_ROOT, "scripts", "migrate-profile.mjs");
const BACKFILL_PATH = path.join(REPO_ROOT, "scripts", "backfill-graph.ts");
const PROFILE_LOCK_MODULE_URL = pathToFileURL(
	path.join(REPO_ROOT, "src", "store", "sqlite", "profile-lock.ts"),
).href;

const tempDirs: string[] = [];
function mkTempDir(prefix = "lh-m0-07-t6-case-"): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

function copyDirRecursive(src: string, dest: string): void {
	fs.mkdirSync(dest, { recursive: true });
	for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
		const source = path.join(src, entry.name);
		const target = path.join(dest, entry.name);
		if (entry.isDirectory()) copyDirRecursive(source, target);
		else if (entry.isFile()) fs.copyFileSync(source, target);
	}
}

function sha256File(file: string): string {
	return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

/** Snapshot every path under `root` (regular files by SHA-256, symlinks by target). */
function snapshotTree(root: string): Record<string, string> {
	const out: Record<string, string> = {};
	if (!fs.existsSync(root)) return out;
	const walk = (dir: string, prefix: string): void => {
		for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
			const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
			const full = path.join(dir, entry.name);
			const stat = fs.lstatSync(full);
			if (stat.isSymbolicLink()) out[rel] = `symlink:${fs.readlinkSync(full)}`;
			else if (stat.isDirectory()) walk(full, rel);
			else if (stat.isFile()) out[rel] = sha256File(full);
		}
	};
	walk(root, "");
	return out;
}

function writeLockFile(dataDir: string, pid = process.pid): string {
	const lockPath = path.join(dataDir, PROFILE_LOCK_FILENAME);
	fs.mkdirSync(dataDir, { recursive: true });
	fs.writeFileSync(
		lockPath,
		`${JSON.stringify({ version: 1, pid, ownerToken: randomUUID(), acquiredAt: new Date().toISOString() })}\n`,
		"utf8",
	);
	return lockPath;
}

function createLegacySource(dest: string): string {
	copyDirRecursive(LEGACY_FIXTURE, dest);
	return dest;
}

function createBundle(work: string, name = "bundle"): string {
	const bundleDir = path.join(work, name);
	exportProfile({
		sourceDir: LEGACY_FIXTURE,
		bundleDir,
		sourceFilesRoot: path.join(LEGACY_FIXTURE, "source-files"),
		sourceOs: "win32",
	});
	return bundleDir;
}

function assertGuard(err: unknown, code: string): boolean {
	assert.ok(err instanceof LegacyMigrationGuardError, `expected LegacyMigrationGuardError, got ${String(err)}`);
	assert.equal(err.code, code);
	return true;
}

function runCli(args: string[], env: NodeJS.ProcessEnv = process.env) {
	return spawnSync(process.execPath, [CLI_PATH, ...args], {
		cwd: REPO_ROOT,
		env,
		encoding: "utf8",
	});
}

afterEach(() => {
	releaseAllProfileLocks();
	while (tempDirs.length > 0) {
		fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
	}
});

after(() => {
	for (const [key, value] of Object.entries(priorEnv)) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	releaseAllProfileLocks();
	fs.rmSync(ISOLATED_STORE_ROOT, { recursive: true, force: true });
});

describe("M0-07-T6 import fail-closed guards", () => {
	it("rejects every v0.9 SQLite marker in an existing target for dry-run and apply with 0 bytes changed", () => {
		const work = mkTempDir();
		const bundleDir = createBundle(work);
		for (const marker of ["learnharness.db", "learnharness.db-wal", "learnharness.db-shm", "learnharness.db-journal"]) {
			const targetDir = path.join(work, `target-${marker.replace(/[^a-z-]/g, "_")}`);
			fs.mkdirSync(path.join(targetDir, "chats"), { recursive: true });
			fs.writeFileSync(path.join(targetDir, "settings.json"), '{"legacy":true}\n', "utf8");
			fs.writeFileSync(path.join(targetDir, "chats", "legacy-chat.json"), '{"id":"legacy-chat"}\n', "utf8");
			fs.writeFileSync(path.join(targetDir, marker), "sqlite-bytes", "utf8");
			const before = snapshotTree(targetDir);

			assert.throws(
				() => importProfile({ bundleDir, targetDir, dryRun: true }),
				(err) => assertGuard(err, "SQLITE_PROFILE_UNSUPPORTED"),
			);
			assert.deepEqual(snapshotTree(targetDir), before, `${marker}: dry-run mutated targetDir`);

			assert.throws(
				() => importProfile({ bundleDir, targetDir, dryRun: false }),
				(err) => assertGuard(err, "SQLITE_PROFILE_UNSUPPORTED"),
			);
			assert.deepEqual(snapshotTree(targetDir), before, `${marker}: apply mutated targetDir`);
			assert.equal(fs.existsSync(path.join(targetDir, PROFILE_LOCK_FILENAME)), false, `${marker}: lock leaked`);
		}
	});

	it("rejects active, stale, and same-process .profile.lock targets without changing them", () => {
		const work = mkTempDir();
		const bundleDir = createBundle(work);

		const activeTarget = path.join(work, "target-active-lock");
		fs.mkdirSync(activeTarget, { recursive: true });
		fs.writeFileSync(path.join(activeTarget, "settings.json"), '{"legacy":true}\n', "utf8");
		writeLockFile(activeTarget, process.pid);
		const activeBefore = snapshotTree(activeTarget);
		for (const dryRun of [true, false]) {
			assert.throws(
				() => importProfile({ bundleDir, targetDir: activeTarget, dryRun }),
				(err) => {
					assert.ok(err instanceof ProfileLockError, `expected ProfileLockError, got ${String(err)}`);
					assert.equal(err.reason, "active");
					return true;
				},
			);
			assert.deepEqual(snapshotTree(activeTarget), activeBefore, "active lock target changed");
		}

		const staleTarget = path.join(work, "target-stale-lock");
		fs.mkdirSync(staleTarget, { recursive: true });
		writeLockFile(staleTarget, 2_147_483_647);
		const staleBefore = snapshotTree(staleTarget);
		assert.throws(
			() => importProfile({ bundleDir, targetDir: staleTarget, dryRun: true }),
			(err) => {
				assert.ok(err instanceof ProfileLockError);
				assert.equal(err.reason, "stale");
				return true;
			},
		);
		assert.deepEqual(snapshotTree(staleTarget), staleBefore);

		const leaseTarget = path.join(work, "target-in-process-lease");
		fs.mkdirSync(leaseTarget, { recursive: true });
		const lease = acquireProfileOwnerLock(leaseTarget);
		const leaseBefore = snapshotTree(leaseTarget);
		try {
			for (const dryRun of [true, false]) {
				assert.throws(
					() => importProfile({ bundleDir, targetDir: leaseTarget, dryRun }),
					(err) => {
						assert.ok(err instanceof ProfileLockError, `expected ProfileLockError, got ${String(err)}`);
						assert.equal(err.reason, "active");
						assert.equal(err.ownerPid, process.pid);
						return true;
					},
				);
				assert.deepEqual(snapshotTree(leaseTarget), leaseBefore, "in-process lease target changed");
			}
		} finally {
			lease.release();
		}
		assert.deepEqual(snapshotTree(leaseTarget), {}, "lease target not restored after release");
	});

	it("rejects interrupted restore/migration markers for dry-run and apply with 0 bytes changed", () => {
		const work = mkTempDir();
		const bundleDir = createBundle(work);
		const rollbackId = randomUUID();
		const cases: Array<{ name: string; make: (target: string) => void }> = [
			{
				name: `.restore-rollback-${rollbackId}`,
				make: (target) => {
					const rollback = path.join(target, `.restore-rollback-${rollbackId}`);
					fs.mkdirSync(rollback, { recursive: true });
					fs.writeFileSync(path.join(rollback, "learnharness.db"), "rollback");
				},
			},
			{ name: ".restore-committed", make: (target) => fs.writeFileSync(path.join(target, ".restore-committed"), "{}") },
			{ name: ".migrating-deadbeef", make: (target) => fs.writeFileSync(path.join(target, ".migrating-deadbeef"), "stage") },
			{
				name: "learnharness.db.migrating-deadbeef",
				make: (target) => fs.writeFileSync(path.join(target, "learnharness.db.migrating-deadbeef"), "stage"),
			},
		];

		for (const testCase of cases) {
			const targetDir = path.join(work, `target-${testCase.name.replace(/[^a-zA-Z0-9-]/g, "_")}`);
			fs.mkdirSync(targetDir, { recursive: true });
			fs.writeFileSync(path.join(targetDir, "settings.json"), '{"legacy":true}\n', "utf8");
			testCase.make(targetDir);
			const before = snapshotTree(targetDir);

			assert.throws(
				() => importProfile({ bundleDir, targetDir, dryRun: true }),
				(err) => assertGuard(err, "PROFILE_RECOVERY_PENDING"),
			);
			assert.deepEqual(snapshotTree(targetDir), before, `${testCase.name}: dry-run changed target`);

			assert.throws(
				() => importProfile({ bundleDir, targetDir, dryRun: false }),
				(err) => assertGuard(err, "PROFILE_RECOVERY_PENDING"),
			);
			assert.deepEqual(snapshotTree(targetDir), before, `${testCase.name}: apply changed target`);
			assert.equal(fs.existsSync(path.join(targetDir, PROFILE_LOCK_FILENAME)), false);
		}
	});

	it("holds .profile.lock during apply (a parallel acquire fails) and removes it afterwards", () => {
		const work = mkTempDir();
		const bundleDir = createBundle(work);
		const targetDir = path.join(work, "target");
		fs.mkdirSync(targetDir, { recursive: true });
		fs.writeFileSync(path.join(targetDir, "sentinel.txt"), "keep", "utf8");

		const childScript = path.join(work, "child-acquire-lock.mjs");
		fs.writeFileSync(
			childScript,
			[
				`import { acquireProfileOwnerLock } from ${JSON.stringify(PROFILE_LOCK_MODULE_URL)};`,
				"try {",
				"  const lease = acquireProfileOwnerLock(process.argv[2]);",
				"  lease.release();",
				'  console.log(JSON.stringify({ acquired: true }));',
				"} catch (err) {",
				"  console.log(JSON.stringify({ acquired: false, name: err.name, code: err.code, reason: err.reason, message: err.message }));",
				"}",
			].join("\n"),
			"utf8",
		);

		let observedLease: { lockPath: string; dataDir: string } | undefined;
		let childResult: Record<string, unknown> | undefined;
		const report = importProfile({
			bundleDir,
			targetDir,
			dryRun: false,
			targetPlatform: "linux",
			_onLockAcquired: (lease) => {
				observedLease = lease;
				assert.equal(fs.existsSync(lease.lockPath), true, "lock file must exist while the hook runs");
				const raw = execFileSync(process.execPath, [childScript, targetDir], { encoding: "utf8" });
				childResult = JSON.parse(raw.trim().split(/\r?\n/).at(-1)!);
			},
		});

		assert.equal(report.integrity.valid, true);
		assert.ok(report.bytesWrittenToTarget > 0);
		assert.ok(observedLease);
		assert.equal(childResult?.acquired, false);
		assert.equal(childResult?.name, "ProfileLockError");
		assert.equal(childResult?.reason, "active");
		assert.equal(fs.existsSync(path.join(targetDir, PROFILE_LOCK_FILENAME)), false, "import must release its lock");
		assert.equal(fs.existsSync(path.join(targetDir, "sentinel.txt")), true, "apply must preserve existing sentinel");
	});
});

describe("M0-07-T6 export fail-closed guards and TOCTOU protection", () => {
	it("rejects SQLite sources even with legacy JSON folders and creates no bundle/files", () => {
		const work = mkTempDir();
		const sourceDir = createLegacySource(path.join(work, "source-sqlite"));
		fs.writeFileSync(path.join(sourceDir, "learnharness.db"), "sqlite-bytes", "utf8");
		fs.writeFileSync(path.join(sourceDir, "learnharness.db-wal"), "wal-bytes", "utf8");
		const before = snapshotTree(sourceDir);
		const bundleDir = path.join(work, "bundle");
		assert.throws(
			() => exportProfile({ sourceDir, bundleDir, sourceFilesRoot: path.join(sourceDir, "source-files") }),
			(err) => assertGuard(err, "SQLITE_PROFILE_UNSUPPORTED"),
		);
		assert.deepEqual(snapshotTree(sourceDir), before, "export mutated the SQLite source");
		assert.equal(fs.existsSync(bundleDir), false, "no bundle may be published for a SQLite source");
	});

	it("rejects locked sources and every interrupted restore/migration marker without writing", () => {
		const work = mkTempDir();
		const lockedSource = createLegacySource(path.join(work, "source-locked"));
		writeLockFile(lockedSource, process.pid);
		const lockedBefore = snapshotTree(lockedSource);
		assert.throws(
			() => exportProfile({ sourceDir: lockedSource, bundleDir: path.join(work, "locked-bundle") }),
			(err) => {
				assert.ok(err instanceof ProfileLockError, `expected ProfileLockError, got ${String(err)}`);
				return true;
			},
		);
		assert.deepEqual(snapshotTree(lockedSource), lockedBefore);
		assert.equal(fs.existsSync(path.join(work, "locked-bundle")), false);

		const markerCases = [
			`.restore-rollback-${randomUUID()}`,
			".restore-committed",
			".migrating-deadbeef",
			"learnharness.db.migrating-deadbeef",
		];
		for (const marker of markerCases) {
			const sourceDir = createLegacySource(path.join(work, `source-${marker.replace(/[^a-zA-Z0-9-]/g, "_")}`));
			if (marker.startsWith(".restore-rollback-")) {
				fs.mkdirSync(path.join(sourceDir, marker), { recursive: true });
				fs.writeFileSync(path.join(sourceDir, marker, "learnharness.db"), "rollback");
			} else {
				fs.writeFileSync(path.join(sourceDir, marker), "marker", "utf8");
			}
			const before = snapshotTree(sourceDir);
			const bundleDir = path.join(work, `bundle-${marker.replace(/[^a-zA-Z0-9-]/g, "_")}`);
			assert.throws(
				() => exportProfile({ sourceDir, bundleDir }),
				(err) => assertGuard(err, "PROFILE_RECOVERY_PENDING"),
			);
			assert.deepEqual(snapshotTree(sourceDir), before, `${marker}: export mutated source`);
			assert.equal(fs.existsSync(bundleDir), false, `${marker}: bundle was published`);
		}
	});

	it("7a: rejects a bundle path that physically resolves into the source through a junction/symlink before any write", () => {
		const work = mkTempDir("lh-m0-07-t6-7a-");
		const sourceDir = createLegacySource(path.join(work, "source"));
		const linkPath = path.join(work, "source-link");
		fs.symlinkSync(sourceDir, linkPath, process.platform === "win32" ? "junction" : "dir");
		const before = snapshotTree(sourceDir);
		const nestedExport = path.join(sourceDir, "nested-export");

		for (const bundleDir of [path.join(linkPath, "nested-export"), linkPath]) {
			assert.throws(
				() =>
					exportProfile({
						sourceDir,
						bundleDir,
						sourceFilesRoot: path.join(sourceDir, "source-files"),
						sourceOs: "win32",
					}),
				(error: Error) => /inside the source profile directory|symbolic link/i.test(error.message),
				`bundleDir ${bundleDir} must be rejected before writing`,
			);
			assert.equal(fs.existsSync(nestedExport), false, "no output directory may be created inside sourceDir");
			assert.equal(fs.existsSync(path.join(bundleDir, "manifest.json")), false, "no manifest may be published");
		}
		assert.deepEqual(snapshotTree(sourceDir), before, "sourceDir must stay byte-for-byte untouched");
	});

	it("7b: refuses manifest publication when a real profile boot starts after bundle payload verification", { timeout: 120_000 }, () => {
		const work = mkTempDir("lh-m0-07-t6-7b-");
		const sourceDir = createLegacySource(path.join(work, "source"));
		const bundleDir = path.join(work, "bundle");
		let boot: ReturnType<typeof bootstrapProfileStorage> | undefined;
		try {
			assert.throws(
				() =>
					exportProfile({
						sourceDir,
						bundleDir,
						sourceFilesRoot: path.join(sourceDir, "source-files"),
						sourceOs: "win32",
						_onAfterBundleVerifyForTest: () => {
							const bootResult = bootstrapProfileStorage(sourceDir);
							boot = bootResult;
							if (!bootResult.ok) {
								throw new Error(`bootstrap failed: ${bootResult.code} ${bootResult.error}`);
							}
						},
					}),
				(err) => {
					assert.ok(
						err instanceof ProfileLockError ||
							(err instanceof LegacyMigrationGuardError &&
								(err.code === "SQLITE_PROFILE_UNSUPPORTED" || err.code === "EXPORT_TOCTOU_CONFLICT")),
						`expected a recovery/lock rejection, got ${String(err)}`,
					);
					return true;
				},
			);
			assert.equal(fs.existsSync(path.join(bundleDir, "manifest.json")), false, "manifest must not be published");
			assert.equal(fs.existsSync(bundleDir), false, "incomplete new bundle must be cleaned up");
		} finally {
			if (boot?.ok) boot.lease.release();
			closeAllAppDbs();
			releaseAllProfileLocks();
		}
	});

	it("7a (residual): rejects a pre-existing junction/symlink in a bundle subdirectory (bundle/prompts -> sourceDir) before writing into sourceDir", () => {
		const work = mkTempDir("lh-m0-07-t6-7a-subdir-");
		const sourceDir = createLegacySource(path.join(work, "source"));
		const bundleDir = path.join(work, "bundle");
		fs.mkdirSync(bundleDir, { recursive: true });
		fs.symlinkSync(sourceDir, path.join(bundleDir, "prompts"), process.platform === "win32" ? "junction" : "dir");
		const before = snapshotTree(sourceDir);

		assert.throws(
			() =>
				exportProfile({
					sourceDir,
					bundleDir,
					sourceFilesRoot: path.join(sourceDir, "source-files"),
					sourceOs: "win32",
				}),
			(error: Error) => /symbolic link|junction|inside the source profile directory/i.test(error.message),
			"bundle/prompts junction pointing to sourceDir must be rejected before any write",
		);
		assert.equal(fs.existsSync(path.join(sourceDir, "teacher")), false, "must NOT write teacher/20-teaching.md into sourceDir");
		assert.equal(fs.existsSync(path.join(bundleDir, "manifest.json")), false, "manifest must not be published");
		assert.deepEqual(snapshotTree(sourceDir), before, "sourceDir must stay byte-identical");
	});

	it("7b (residual): aborts with EXPORT_TOCTOU_CONFLICT and publishes no manifest when a bundle payload is mutated after checksum verification", () => {
		const work = mkTempDir("lh-m0-07-t6-7b-tamper-");
		const sourceDir = createLegacySource(path.join(work, "source"));
		const bundleDir = path.join(work, "bundle");
		const before = snapshotTree(sourceDir);

		assert.throws(
			() =>
				exportProfile({
					sourceDir,
					bundleDir,
					sourceFilesRoot: path.join(sourceDir, "source-files"),
					sourceOs: "win32",
					_onAfterBundleVerifyForTest: (workDir) => {
						const target = path.join(workDir ?? bundleDir, "prompts", "teacher", "20-teaching.md");
						fs.appendFileSync(target, "\n<!-- tampered-after-verify -->\n", "utf8");
					},
				}),
			(err) => assertGuard(err, "EXPORT_TOCTOU_CONFLICT"),
		);
		assert.equal(fs.existsSync(path.join(bundleDir, "manifest.json")), false, "manifest with stale SHA-256 must not be published");
		assert.equal(fs.existsSync(bundleDir), false, "incomplete new bundle must not remain on disk");
		assert.deepEqual(snapshotTree(sourceDir), before, "sourceDir must remain byte-identical");
	});

	it("7b-existing (Re-Review 2 #1): never publishes even a transient stale manifest.json when an existing non-empty destination payload is modified during the final source scan", () => {
		const work = mkTempDir("lh-m0-07-t6-7b-existing-");
		const sourceDir = createLegacySource(path.join(work, "source"));
		const bundleDir = path.join(work, "bundle-existing");
		fs.mkdirSync(bundleDir, { recursive: true });
		const sentinelPath = path.join(bundleDir, "sentinel.txt");
		fs.writeFileSync(sentinelPath, "keep-me\n", "utf8");

		const targetSettingsPath = path.join(bundleDir, "settings.json");
		const targetManifestPath = path.join(bundleDir, "manifest.json");
		const realSourceDir = fs.realpathSync.native(sourceDir);
		const fsMutable = fs as unknown as { lstatSync: typeof fs.lstatSync; renameSync: typeof fs.renameSync };
		const origLstatSync = fsMutable.lstatSync;
		const origRenameSync = fsMutable.renameSync;
		let tampered = false;
		let manifestRenamedToTarget = false;

		fsMutable.renameSync = ((oldPath: fs.PathLike, newPath: fs.PathLike) => {
			if (path.resolve(String(newPath)).toLowerCase() === path.resolve(targetManifestPath).toLowerCase()) {
				manifestRenamedToTarget = true;
			}
			return origRenameSync(oldPath, newPath);
		}) as typeof fs.renameSync;

		fsMutable.lstatSync = ((target: fs.PathLike, ...rest: unknown[]) => {
			if (
				!tampered &&
				path.resolve(String(target)).toLowerCase() === path.resolve(realSourceDir).toLowerCase() &&
				fs.existsSync(targetSettingsPath)
			) {
				tampered = true;
				fs.appendFileSync(targetSettingsPath, "\n", "utf8");
			}
			return (origLstatSync as (...args: unknown[]) => unknown)(target, ...rest);
		}) as typeof fs.lstatSync;

		try {
			assert.throws(
				() =>
					exportProfile({
						sourceDir,
						bundleDir,
						sourceFilesRoot: path.join(sourceDir, "source-files"),
						sourceOs: "win32",
					}),
				(err) => assertGuard(err, "EXPORT_TOCTOU_CONFLICT"),
			);
		} finally {
			fsMutable.lstatSync = origLstatSync;
			fsMutable.renameSync = origRenameSync;
		}

		assert.equal(tampered, true, "test hook must have tampered destination settings.json during final source scan");
		assert.equal(manifestRenamedToTarget, false, "manifest.json must NEVER be renamed into place with a stale SHA-256");
		assert.equal(fs.existsSync(targetManifestPath), false, "manifest.json must not exist after abort");
		assert.equal(fs.readFileSync(sentinelPath, "utf8"), "keep-me\n", "pre-existing sentinel file must be preserved");
	});

	it("7b-concurrent (Re-Review 3 #1): exclusive bundle export lock blocks a concurrent second export until the first finishes or rolls back, then allows sequential export", () => {
		for (const mutateSourceA of [false, true]) {
			const work = mkTempDir(`lh-m0-07-t6-7b-concurrent-${mutateSourceA ? "srcmut" : "clean"}-`);
			const sourceA = createLegacySource(path.join(work, "source-a"));
			const sourceB = createLegacySource(path.join(work, "source-b"));
			fs.writeFileSync(
				path.join(sourceB, "settings.json"),
				`${JSON.stringify({ theme: "source-b-distinct", updatedAt: "2026-12-07T12:00:00.000Z" }, null, "\t")}\n`,
				"utf8",
			);
			const bundleDir = path.join(work, "shared-bundle");
			const realSourceA = fs.realpathSync.native(sourceA);
			const manifestPath = path.join(bundleDir, "manifest.json");

			const fsMutable = fs as unknown as { lstatSync: typeof fs.lstatSync };
			const origLstatSync = fsMutable.lstatSync;
			let triedConcurrentB = false;
			let concurrentBRejected = false;
			let inExportB = false;

			fsMutable.lstatSync = ((target: fs.PathLike, ...rest: unknown[]) => {
				if (
					!inExportB &&
					!triedConcurrentB &&
					path.resolve(String(target)).toLowerCase() === path.resolve(realSourceA).toLowerCase() &&
					fs.existsSync(manifestPath)
				) {
					triedConcurrentB = true;
					inExportB = true;
					try {
						assert.throws(
							() =>
								exportProfile({
									sourceDir: sourceB,
									bundleDir,
									sourceFilesRoot: path.join(sourceB, "source-files"),
									sourceOs: "win32",
								}),
							(err) => assertGuard(err, "EXPORT_TOCTOU_CONFLICT"),
						);
						concurrentBRejected = true;
						if (mutateSourceA) {
							fs.appendFileSync(path.join(sourceA, "settings.json"), "\n", "utf8");
						}
					} finally {
						inExportB = false;
					}
				}
				return (origLstatSync as (...args: unknown[]) => unknown)(target, ...rest);
			}) as typeof fs.lstatSync;

			try {
				if (mutateSourceA) {
					assert.throws(
						() =>
							exportProfile({
								sourceDir: sourceA,
								bundleDir,
								sourceFilesRoot: path.join(sourceA, "source-files"),
								sourceOs: "win32",
							}),
						(err) => assertGuard(err, "EXPORT_TOCTOU_CONFLICT"),
					);
					assert.equal(fs.existsSync(bundleDir), false, "aborted new destination must be removed cleanly");
				} else {
					const repA = exportProfile({
						sourceDir: sourceA,
						bundleDir,
						sourceFilesRoot: path.join(sourceA, "source-files"),
						sourceOs: "win32",
					});
					assert.equal(fs.existsSync(manifestPath), true);
					assert.ok(repA.manifest.fileChecksums["settings.json"]);
				}
			} finally {
				fsMutable.lstatSync = origLstatSync;
			}

			assert.equal(triedConcurrentB, true, "concurrent export B must have been attempted during A's post-publish check");
			assert.equal(concurrentBRejected, true, "concurrent export B must be rejected while A holds the bundle export lock");

			// Once A finishes/rolls back and releases the lock, sequential export B must succeed cleanly.
			const repB = exportProfile({
				sourceDir: sourceB,
				bundleDir,
				sourceFilesRoot: path.join(sourceB, "source-files"),
				sourceOs: "win32",
			});
			assert.equal(fs.existsSync(manifestPath), true);
			assert.equal(
				JSON.parse(fs.readFileSync(path.join(bundleDir, "settings.json"), "utf8")).theme,
				"source-b-distinct",
			);
			assert.ok(repB.manifest.fileChecksums["settings.json"]);
		}
	});

	it("7b-postpublish-tamper (Re-Review 3 #2): catches payload mutation during post-publish source scan for both fresh and existing destinations", () => {
		for (const existing of [false, true]) {
			const work = mkTempDir(`lh-m0-07-t6-7b-posttamper-${existing ? "existing" : "fresh"}-`);
			const sourceDir = createLegacySource(path.join(work, "source"));
			const bundleDir = path.join(work, "bundle");
			const sentinelPath = path.join(bundleDir, "sentinel.txt");
			if (existing) {
				fs.mkdirSync(bundleDir, { recursive: true });
				fs.writeFileSync(sentinelPath, "keep-me\n", "utf8");
			}
			const realSourceDir = fs.realpathSync.native(sourceDir);
			const manifestPath = path.join(bundleDir, "manifest.json");
			const settingsPath = path.join(bundleDir, "settings.json");

			const fsMutable = fs as unknown as { lstatSync: typeof fs.lstatSync };
			const origLstatSync = fsMutable.lstatSync;
			let tampered = false;
			fsMutable.lstatSync = ((target: fs.PathLike, ...rest: unknown[]) => {
				if (
					!tampered &&
					path.resolve(String(target)).toLowerCase() === path.resolve(realSourceDir).toLowerCase() &&
					fs.existsSync(manifestPath)
				) {
					tampered = true;
					fs.appendFileSync(settingsPath, "\n<!-- post-publish-tamper -->\n", "utf8");
				}
				return (origLstatSync as (...args: unknown[]) => unknown)(target, ...rest);
			}) as typeof fs.lstatSync;

			try {
				assert.throws(
					() =>
						exportProfile({
							sourceDir,
							bundleDir,
							sourceFilesRoot: path.join(sourceDir, "source-files"),
							sourceOs: "win32",
						}),
					(err) => assertGuard(err, "EXPORT_TOCTOU_CONFLICT"),
				);
			} finally {
				fsMutable.lstatSync = origLstatSync;
			}

			assert.equal(tampered, true, "test hook must have tampered settings.json during post-publish source scan");
			assert.equal(fs.existsSync(manifestPath), false, "corrupt manifest.json must not remain on disk");
			if (existing) {
				assert.equal(fs.readFileSync(sentinelPath, "utf8"), "keep-me\n", "sentinel must survive rollback");
				assert.equal(fs.existsSync(settingsPath), false, "newly written tampered payload must be removed");
			} else {
				assert.equal(fs.existsSync(bundleDir), false, "aborted fresh bundle dir must be removed completely");
			}
		}
	});

	it("7b-manifest-rename (Re-Review 3 #3): retries transient Windows EPERM on manifest rename and restores a previously valid bundle on permanent rename failure", () => {
		const work = mkTempDir("lh-m0-07-t6-7b-eperm-");
		const sourceDir = createLegacySource(path.join(work, "source"));
		const bundleDir = path.join(work, "bundle");
		// Seed a previously valid bundle V1
		exportProfile({
			sourceDir,
			bundleDir,
			sourceFilesRoot: path.join(sourceDir, "source-files"),
			sourceOs: "win32",
		});
		const snapshotV1 = snapshotTree(bundleDir);
		assert.ok(Object.keys(snapshotV1).length >= 3, "V1 bundle must contain manifest + payloads");

		// Modify sourceDir to create V2
		fs.writeFileSync(
			path.join(sourceDir, "settings.json"),
			`${JSON.stringify({ theme: "v2-updated", updatedAt: "2026-12-07T13:00:00.000Z" }, null, "\t")}\n`,
			"utf8",
		);
		const manifestPath = path.join(bundleDir, "manifest.json");
		const fsMutable = fs as unknown as { renameSync: typeof fs.renameSync };
		const origRenameSync = fsMutable.renameSync;

		// (a) Permanent rename error (EIO) must NOT destroy V1 — all V1 payloads + manifest must be restored byte-identical.
		fsMutable.renameSync = ((oldPath: fs.PathLike, newPath: fs.PathLike) => {
			if (path.resolve(String(newPath)).toLowerCase() === path.resolve(manifestPath).toLowerCase()) {
				const err = new Error("simulated permanent rename failure") as NodeJS.ErrnoException;
				err.code = "EIO";
				throw err;
			}
			return origRenameSync(oldPath, newPath);
		}) as typeof fs.renameSync;
		try {
			assert.throws(
				() =>
					exportProfile({
						sourceDir,
						bundleDir,
						sourceFilesRoot: path.join(sourceDir, "source-files"),
						sourceOs: "win32",
					}),
				/simulated permanent rename failure/,
			);
		} finally {
			fsMutable.renameSync = origRenameSync;
		}
		assert.deepEqual(snapshotTree(bundleDir), snapshotV1, "previously valid V1 bundle must be restored byte-identical on permanent rename failure");

		// (b) Single transient EPERM on Windows must retry and succeed with V2.
		if (process.platform === "win32") {
			let injected = 0;
			fsMutable.renameSync = ((oldPath: fs.PathLike, newPath: fs.PathLike) => {
				if (injected === 0 && path.resolve(String(newPath)).toLowerCase() === path.resolve(manifestPath).toLowerCase()) {
					injected++;
					const err = new Error("EPERM: transient scanner lock") as NodeJS.ErrnoException;
					err.code = "EPERM";
					throw err;
				}
				return origRenameSync(oldPath, newPath);
			}) as typeof fs.renameSync;
			try {
				const repV2 = exportProfile({
					sourceDir,
					bundleDir,
					sourceFilesRoot: path.join(sourceDir, "source-files"),
					sourceOs: "win32",
				});
				assert.equal(injected, 1, "transient EPERM must have been injected once");
				assert.equal(JSON.parse(fs.readFileSync(path.join(bundleDir, "settings.json"), "utf8")).theme, "v2-updated");
				assert.ok(repV2.manifest.fileChecksums["settings.json"]);
			} finally {
				fsMutable.renameSync = origRenameSync;
			}
		}
	});

	it("7a-temp-in-source (Re-Review 3 #4): never writes a staging directory into --source even when TEMP/TMP/TMPDIR point at sourceDir", () => {
		const work = mkTempDir("lh-m0-07-t6-7a-temp-");
		const sourceDir = createLegacySource(path.join(work, "source"));
		const bundleDir = path.join(work, "existing-bundle");
		fs.mkdirSync(bundleDir, { recursive: true });
		const before = snapshotTree(sourceDir);
		const origTemp = process.env.TEMP;
		const origTmp = process.env.TMP;
		const origTmpDir = process.env.TMPDIR;
		const fsMutable = fs as unknown as { mkdtempSync: typeof fs.mkdtempSync };
		const origMkdtempSync = fsMutable.mkdtempSync;
		const realSourceDir = fs.realpathSync.native(sourceDir);
		let mkdtempInSource = false;

		process.env.TEMP = sourceDir;
		process.env.TMP = sourceDir;
		process.env.TMPDIR = sourceDir;
		fsMutable.mkdtempSync = ((prefix: string, ...rest: unknown[]) => {
			const resolvedPrefix = path.resolve(prefix);
			if (resolvedPrefix.toLowerCase().startsWith(realSourceDir.toLowerCase())) {
				mkdtempInSource = true;
			}
			return (origMkdtempSync as (...args: unknown[]) => string)(prefix, ...rest);
		}) as typeof fs.mkdtempSync;

		try {
			const report = exportProfile({
				sourceDir,
				bundleDir,
				sourceFilesRoot: path.join(sourceDir, "source-files"),
				sourceOs: "win32",
			});
			assert.equal(report.manifest.counts.chats, 2);
		} finally {
			fsMutable.mkdtempSync = origMkdtempSync;
			if (origTemp === undefined) delete process.env.TEMP;
			else process.env.TEMP = origTemp;
			if (origTmp === undefined) delete process.env.TMP;
			else process.env.TMP = origTmp;
			if (origTmpDir === undefined) delete process.env.TMPDIR;
			else process.env.TMPDIR = origTmpDir;
		}

		assert.equal(mkdtempInSource, false, "mkdtempSync must NEVER target sourceDir even when TEMP/TMP point to it");
		assert.deepEqual(snapshotTree(sourceDir), before, "sourceDir must stay strictly read-only and byte-identical");
	});

	it("7b-alias-lock (Re-Review 4 #1): locks the canonical NTFS path so 8.3 short name and long name (and parent junction aliases) share one export lock", () => {
		const work = mkTempDir("lh-m0-07-t6-7b-alias-");
		const sourceA = createLegacySource(path.join(work, "source-a"));
		const sourceB = createLegacySource(path.join(work, "source-b"));
		fs.writeFileSync(
			path.join(sourceB, "settings.json"),
			`${JSON.stringify({ theme: "alias-b-distinct", updatedAt: "2026-12-07T14:00:00.000Z" }, null, "\t")}\n`,
			"utf8",
		);
		const bundleLong = path.join(work, "very-long-bundle-directory-name");
		fs.mkdirSync(bundleLong, { recursive: true });

		// Collect all alias paths that physically point to bundleLong:
		// 1. Parent junction alias (always available)
		const parentAlias = path.join(work, "parent-alias");
		fs.symlinkSync(work, parentAlias, process.platform === "win32" ? "junction" : "dir");
		const aliasPaths: string[] = [path.join(parentAlias, "very-long-bundle-directory-name")];

		// 2. Windows NTFS 8.3 short name when enabled on the temp volume
		if (process.platform === "win32") {
			const probe = spawnSync("cmd.exe", ["/d", "/s", "/c", `for %I in ("${bundleLong}") do @echo %~sI`], {
				encoding: "utf8",
				windowsHide: true,
				windowsVerbatimArguments: true,
			});
			const shortPath = (probe.stdout ?? "").trim();
			assert.ok(
				shortPath && shortPath.toLowerCase() !== bundleLong.toLowerCase() && fs.existsSync(shortPath),
				`expected Windows 8.3 short path for ${bundleLong}, got "${shortPath}" (stderr=${probe.stderr})`,
			);
			aliasPaths.unshift(shortPath);
		}

		const realSourceA = fs.realpathSync.native(sourceA);
		const manifestPath = path.join(bundleLong, "manifest.json");
		for (const aliasBundle of aliasPaths) {
			fs.rmSync(manifestPath, { force: true });
			const fsMutable = fs as unknown as { lstatSync: typeof fs.lstatSync };
			const origLstatSync = fsMutable.lstatSync;
			let triedAlias = false;
			let aliasRejected = false;
			let inExportB = false;

			fsMutable.lstatSync = ((target: fs.PathLike, ...rest: unknown[]) => {
				if (
					!inExportB &&
					!triedAlias &&
					path.resolve(String(target)).toLowerCase() === path.resolve(realSourceA).toLowerCase() &&
					fs.existsSync(manifestPath)
				) {
					triedAlias = true;
					inExportB = true;
					try {
						assert.throws(
							() =>
								exportProfile({
									sourceDir: sourceB,
									bundleDir: aliasBundle,
									sourceFilesRoot: path.join(sourceB, "source-files"),
									sourceOs: "win32",
								}),
							(err) => assertGuard(err, "EXPORT_TOCTOU_CONFLICT"),
							`concurrent export via alias ${aliasBundle} must share canonical lock with ${bundleLong}`,
						);
						aliasRejected = true;
					} finally {
						inExportB = false;
					}
				}
				return (origLstatSync as (...args: unknown[]) => unknown)(target, ...rest);
			}) as typeof fs.lstatSync;

			try {
				exportProfile({
					sourceDir: sourceA,
					bundleDir: bundleLong,
					sourceFilesRoot: path.join(sourceA, "source-files"),
					sourceOs: "win32",
				});
			} finally {
				fsMutable.lstatSync = origLstatSync;
			}

			assert.equal(triedAlias, true, `must have attempted concurrent export via alias ${aliasBundle}`);
			assert.equal(aliasRejected, true, `concurrent export via alias ${aliasBundle} must be rejected`);
		}
	});

	it("7b-rmsync-ebusy (Re-Review 4 #2): invalidates manifest.json before recursive cleanup so a Windows EBUSY on rmSync never leaves an aborted bundle valid", () => {
		const work = mkTempDir("lh-m0-07-t6-7b-rmebusy-");
		const sourceDir = createLegacySource(path.join(work, "source"));
		const bundleDir = path.join(work, "fresh-bundle");
		const realSourceDir = fs.realpathSync.native(sourceDir);
		const manifestPath = path.join(bundleDir, "manifest.json");

		const fsMutable = fs as unknown as { lstatSync: typeof fs.lstatSync; rmSync: typeof fs.rmSync };
		const origLstatSync = fsMutable.lstatSync;
		const origRmSync = fsMutable.rmSync;
		let mutatedSource = false;
		let injectedRmError = false;

		fsMutable.lstatSync = ((target: fs.PathLike, ...rest: unknown[]) => {
			if (
				!mutatedSource &&
				path.resolve(String(target)).toLowerCase() === path.resolve(realSourceDir).toLowerCase() &&
				fs.existsSync(manifestPath)
			) {
				mutatedSource = true;
				fs.appendFileSync(path.join(sourceDir, "settings.json"), "\n", "utf8");
			}
			return (origLstatSync as (...args: unknown[]) => unknown)(target, ...rest);
		}) as typeof fs.lstatSync;

		fsMutable.rmSync = ((target: fs.PathLike, options?: fs.RmOptions) => {
			if (path.resolve(String(target)).toLowerCase() === path.resolve(bundleDir).toLowerCase()) {
				injectedRmError = true;
				const err = new Error("EBUSY: resource busy or locked") as NodeJS.ErrnoException;
				err.code = "EBUSY";
				throw err;
			}
			return origRmSync(target, options);
		}) as typeof fs.rmSync;

		try {
			assert.throws(
				() =>
					exportProfile({
						sourceDir,
						bundleDir,
						sourceFilesRoot: path.join(sourceDir, "source-files"),
						sourceOs: "win32",
					}),
				(err) => assertGuard(err, "EXPORT_TOCTOU_CONFLICT"),
			);
		} finally {
			fsMutable.lstatSync = origLstatSync;
			fsMutable.rmSync = origRmSync;
		}

		assert.equal(mutatedSource, true, "source must have mutated during post-publish check");
		assert.equal(injectedRmError, true, "EBUSY must have been injected on rmSync(bundleDir)");
		assert.equal(
			fs.existsSync(manifestPath),
			false,
			"manifest.json MUST be removed/invalidated before rmSync even when rmSync fails with EBUSY",
		);
	});

	it("7b-rollback-dirs-and-backup (Re-Review 4 #3): preserves pre-existing empty directories on rollback and preserves backup copies when payload restore fails", () => {
		// (a) Pre-existing empty directory inside existing bundleDir must survive rollback while export-created dirs are pruned.
		{
			const work = mkTempDir("lh-m0-07-t6-7b-emptydir-");
			const sourceDir = createLegacySource(path.join(work, "source"));
			const bundleDir = path.join(work, "existing-bundle");
			const preExistingEmptyDir = path.join(bundleDir, "prompts", "teacher");
			fs.mkdirSync(preExistingEmptyDir, { recursive: true });

			const manifestPath = path.join(bundleDir, "manifest.json");
			const fsMutable = fs as unknown as { renameSync: typeof fs.renameSync };
			const origRenameSync = fsMutable.renameSync;
			fsMutable.renameSync = ((oldPath: fs.PathLike, newPath: fs.PathLike) => {
				if (path.resolve(String(newPath)).toLowerCase() === path.resolve(manifestPath).toLowerCase()) {
					const err = new Error("simulated manifest EIO") as NodeJS.ErrnoException;
					err.code = "EIO";
					throw err;
				}
				return origRenameSync(oldPath, newPath);
			}) as typeof fs.renameSync;

			try {
				assert.throws(
					() =>
						exportProfile({
							sourceDir,
							bundleDir,
							sourceFilesRoot: path.join(sourceDir, "source-files"),
							sourceOs: "win32",
						}),
					/simulated manifest EIO/,
				);
			} finally {
				fsMutable.renameSync = origRenameSync;
			}

			assert.equal(fs.existsSync(preExistingEmptyDir), true, "pre-existing empty directory prompts/teacher must NOT be deleted by rollback");
			assert.equal(fs.existsSync(path.join(preExistingEmptyDir, "20-teaching.md")), false, "newly written file must be removed");
			assert.equal(fs.existsSync(path.join(bundleDir, "chats")), false, "directory created by the aborted export must be pruned");
		}

		// (b) When restoring a backed-up payload fails during rollback, finally must preserve .prev-backup instead of deleting it.
		{
			const work = mkTempDir("lh-m0-07-t6-7b-restorefail-");
			const sourceDir = createLegacySource(path.join(work, "source"));
			const bundleDir = path.join(work, "existing-v1");
			exportProfile({
				sourceDir,
				bundleDir,
				sourceFilesRoot: path.join(sourceDir, "source-files"),
				sourceOs: "win32",
			});
			const v1SettingsBytes = fs.readFileSync(path.join(bundleDir, "settings.json"));
			const v1ManifestBytes = fs.readFileSync(path.join(bundleDir, "manifest.json"));

			// Update sourceDir for V2
			fs.writeFileSync(
				path.join(sourceDir, "settings.json"),
				`${JSON.stringify({ theme: "v2-fail-restore", updatedAt: "2026-12-07T15:00:00.000Z" }, null, "\t")}\n`,
				"utf8",
			);

			const manifestPath = path.join(bundleDir, "manifest.json");
			const settingsPath = path.join(bundleDir, "settings.json");
			const fsMutable = fs as unknown as { renameSync: typeof fs.renameSync };
			const origRenameSync = fsMutable.renameSync;
			let manifestFailed = false;
			let settingsRestoreFailed = false;

			fsMutable.renameSync = ((oldPath: fs.PathLike, newPath: fs.PathLike) => {
				const target = path.resolve(String(newPath)).toLowerCase();
				if (target === path.resolve(manifestPath).toLowerCase()) {
					manifestFailed = true;
					const err = new Error("simulated manifest EIO") as NodeJS.ErrnoException;
					err.code = "EIO";
					throw err;
				}
				if (manifestFailed && target === path.resolve(settingsPath).toLowerCase()) {
					settingsRestoreFailed = true;
					const err = new Error("simulated rollback payload restore EIO") as NodeJS.ErrnoException;
					err.code = "EIO";
					throw err;
				}
				return origRenameSync(oldPath, newPath);
			}) as typeof fs.renameSync;

			try {
				assert.throws(
					() =>
						exportProfile({
							sourceDir,
							bundleDir,
							sourceFilesRoot: path.join(sourceDir, "source-files"),
							sourceOs: "win32",
						}),
					/backup|preserved|simulated manifest EIO/i,
				);
			} finally {
				fsMutable.renameSync = origRenameSync;
			}

			assert.equal(manifestFailed, true);
			assert.equal(settingsRestoreFailed, true);
			assert.equal(fs.existsSync(manifestPath), false, "mismatched manifest.json must be removed fail-closed when payload restore fails");
			const stageDirs = fs
				.readdirSync(bundleDir)
				.filter((name) => name.startsWith(".lh-export-stage-") || name.startsWith(".lh-export-backup-"));
			assert.equal(stageDirs.length, 1, `expected preserved backup dir after failed rollback, found ${JSON.stringify(stageDirs)}`);
			const preservedRoot = path.join(bundleDir, stageDirs[0]!);
			const preservedSettings = fs.existsSync(path.join(preservedRoot, ".prev-backup", "settings.json"))
				? path.join(preservedRoot, ".prev-backup", "settings.json")
				: path.join(preservedRoot, "settings.json");
			const preservedManifest = fs.existsSync(path.join(preservedRoot, ".prev-backup", "manifest.json"))
				? path.join(preservedRoot, ".prev-backup", "manifest.json")
				: path.join(preservedRoot, "manifest.json");
			assert.deepEqual(fs.readFileSync(preservedSettings), v1SettingsBytes, "V1 settings.json backup must be preserved intact");
			assert.deepEqual(fs.readFileSync(preservedManifest), v1ManifestBytes, "V1 manifest.json backup must be preserved intact");
		}
	});

	it("7b-manifest-invalidation-states (Re-Review 5 #2): handles failed unlink/rename + lstatSync error and reports manifest final state accurately after rmSync", () => {
		for (const rmSyncFails of [false, true]) {
			const work = mkTempDir(`lh-m0-07-t6-7b-inv-${rmSyncFails ? "rmfail" : "rmok"}-`);
			const sourceDir = createLegacySource(path.join(work, "source"));
			const bundleDir = path.join(work, "fresh-bundle");
			const realSourceDir = fs.realpathSync.native(sourceDir);
			const manifestPath = path.join(bundleDir, "manifest.json");
			const manifestKey = path.resolve(manifestPath).toLowerCase();

			const fsMutable = fs as unknown as {
				lstatSync: typeof fs.lstatSync;
				unlinkSync: typeof fs.unlinkSync;
				renameSync: typeof fs.renameSync;
				rmSync: typeof fs.rmSync;
			};
			const origLstatSync = fsMutable.lstatSync;
			const origUnlinkSync = fsMutable.unlinkSync;
			const origRenameSync = fsMutable.renameSync;
			const origRmSync = fsMutable.rmSync;
			let mutatedSource = false;
			let failManifestStatus = false;
			let rmSyncCalled = false;

			fsMutable.lstatSync = ((target: fs.PathLike, ...rest: unknown[]) => {
				const resolvedTarget = path.resolve(String(target)).toLowerCase();
				if (failManifestStatus && resolvedTarget === manifestKey) {
					const err = new Error("EACCES: simulated manifest lstat error") as NodeJS.ErrnoException;
					err.code = "EACCES";
					throw err;
				}
				if (!mutatedSource && resolvedTarget === path.resolve(realSourceDir).toLowerCase() && origLstatSync(manifestPath, { throwIfNoEntry: false })) {
					mutatedSource = true;
					fs.appendFileSync(path.join(sourceDir, "settings.json"), "\n", "utf8");
				}
				return (origLstatSync as (...args: unknown[]) => unknown)(target, ...rest);
			}) as typeof fs.lstatSync;

			fsMutable.unlinkSync = ((target: fs.PathLike) => {
				if (mutatedSource && path.resolve(String(target)).toLowerCase() === manifestKey) {
					const err = new Error("EIO: simulated manifest unlink failure") as NodeJS.ErrnoException;
					err.code = "EIO";
					throw err;
				}
				return origUnlinkSync(target);
			}) as typeof fs.unlinkSync;

			fsMutable.renameSync = ((oldPath: fs.PathLike, newPath: fs.PathLike) => {
				if (mutatedSource && path.resolve(String(oldPath)).toLowerCase() === manifestKey) {
					failManifestStatus = true;
					const err = new Error("EIO: simulated manifest rename failure") as NodeJS.ErrnoException;
					err.code = "EIO";
					throw err;
				}
				return origRenameSync(oldPath, newPath);
			}) as typeof fs.renameSync;

			fsMutable.rmSync = ((target: fs.PathLike, options?: fs.RmOptions) => {
				if (path.resolve(String(target)).toLowerCase() === path.resolve(bundleDir).toLowerCase()) {
					rmSyncCalled = true;
					// Allow the post-rmSync final state check to observe actual disk state.
					failManifestStatus = false;
					if (rmSyncFails) {
						const err = new Error("EBUSY: simulated recursive delete failure") as NodeJS.ErrnoException;
						err.code = "EBUSY";
						throw err;
					}
				}
				return origRmSync(target, options);
			}) as typeof fs.rmSync;

			let caught: unknown;
			try {
				exportProfile({
					sourceDir,
					bundleDir,
					sourceFilesRoot: path.join(sourceDir, "source-files"),
					sourceOs: "win32",
				});
				assert.fail("exportProfile must throw");
			} catch (err) {
				caught = err;
			} finally {
				fsMutable.lstatSync = origLstatSync;
				fsMutable.unlinkSync = origUnlinkSync;
				fsMutable.renameSync = origRenameSync;
				fsMutable.rmSync = origRmSync;
			}

			assert.equal(mutatedSource, true);
			assert.equal(rmSyncCalled, true, "recursive rmSync must NOT be skipped when fallback lstatSync throws");
			assertGuard(caught, "EXPORT_TOCTOU_CONFLICT");
			const msg = caught instanceof Error ? caught.message : String(caught);
			if (rmSyncFails) {
				assert.equal(fs.existsSync(manifestPath), true, "manifest still on disk in rmfail case");
				assert.match(msg, /delete.*manually|could not remove or rename/i, `expected manual-delete diagnostic when manifest still exists, got: ${msg}`);
			} else {
				assert.equal(fs.existsSync(bundleDir), false, "bundleDir must be removed in rmok case");
				assert.doesNotMatch(msg, /delete.*manually|could not remove or rename/i, `must NOT ask user to delete manually after rmSync removed bundleDir, got: ${msg}`);
			}
		}
	});

	it("7b-rollback-manifest-status-error (Re-Review 5 #3): preserves .prev-backup byte-for-byte and reports both recovery path and unresolved manifest when restore and manifest status both fail", () => {
		const work = mkTempDir("lh-m0-07-t6-7b-statuserr-");
		const sourceDir = createLegacySource(path.join(work, "source"));
		const bundleDir = path.join(work, "existing-v1");
		exportProfile({
			sourceDir,
			bundleDir,
			sourceFilesRoot: path.join(sourceDir, "source-files"),
			sourceOs: "win32",
		});
		const v1SettingsBytes = fs.readFileSync(path.join(bundleDir, "settings.json"));
		const v1ManifestBytes = fs.readFileSync(path.join(bundleDir, "manifest.json"));

		fs.writeFileSync(
			path.join(sourceDir, "settings.json"),
			`${JSON.stringify({ theme: "v2-status-err", updatedAt: "2026-12-07T16:00:00.000Z" }, null, "\t")}\n`,
			"utf8",
		);

		const manifestPath = path.join(bundleDir, "manifest.json");
		const settingsPath = path.join(bundleDir, "settings.json");
		const manifestKey = path.resolve(manifestPath).toLowerCase();
		const settingsKey = path.resolve(settingsPath).toLowerCase();

		const fsMutable = fs as unknown as {
			renameSync: typeof fs.renameSync;
			unlinkSync: typeof fs.unlinkSync;
			lstatSync: typeof fs.lstatSync;
		};
		const origRenameSync = fsMutable.renameSync;
		const origUnlinkSync = fsMutable.unlinkSync;
		const origLstatSync = fsMutable.lstatSync;
		let manifestFailed = false;
		let settingsRestoreFailed = false;
		let failManifestInvalidation = false;

		fsMutable.renameSync = ((oldPath: fs.PathLike, newPath: fs.PathLike) => {
			const oldKey = path.resolve(String(oldPath)).toLowerCase();
			const newKey = path.resolve(String(newPath)).toLowerCase();
			if (newKey === manifestKey) {
				manifestFailed = true;
				const err = new Error("simulated manifest EIO") as NodeJS.ErrnoException;
				err.code = "EIO";
				throw err;
			}
			if (manifestFailed && newKey === settingsKey) {
				settingsRestoreFailed = true;
				failManifestInvalidation = true;
				const err = new Error("simulated payload restore EIO") as NodeJS.ErrnoException;
				err.code = "EIO";
				throw err;
			}
			if (failManifestInvalidation && oldKey === manifestKey) {
				const err = new Error("EIO: simulated manifest invalidate rename failure") as NodeJS.ErrnoException;
				err.code = "EIO";
				throw err;
			}
			return origRenameSync(oldPath, newPath);
		}) as typeof fs.renameSync;

		fsMutable.unlinkSync = ((target: fs.PathLike) => {
			if (failManifestInvalidation && path.resolve(String(target)).toLowerCase() === manifestKey) {
				const err = new Error("EIO: simulated manifest unlink failure") as NodeJS.ErrnoException;
				err.code = "EIO";
				throw err;
			}
			return origUnlinkSync(target);
		}) as typeof fs.unlinkSync;

		fsMutable.lstatSync = ((target: fs.PathLike, ...rest: unknown[]) => {
			if (failManifestInvalidation && path.resolve(String(target)).toLowerCase() === manifestKey) {
				const err = new Error("EACCES: simulated manifest status error") as NodeJS.ErrnoException;
				err.code = "EACCES";
				throw err;
			}
			return (origLstatSync as (...args: unknown[]) => unknown)(target, ...rest);
		}) as typeof fs.lstatSync;

		let caught: unknown;
		try {
			exportProfile({
				sourceDir,
				bundleDir,
				sourceFilesRoot: path.join(sourceDir, "source-files"),
				sourceOs: "win32",
			});
			assert.fail("exportProfile must throw");
		} catch (err) {
			caught = err;
		} finally {
			fsMutable.renameSync = origRenameSync;
			fsMutable.unlinkSync = origUnlinkSync;
			fsMutable.lstatSync = origLstatSync;
		}

		assert.equal(manifestFailed, true);
		assert.equal(settingsRestoreFailed, true);
		const msg = caught instanceof Error ? caught.message : String(caught);
		assert.match(msg, /\.prev-backup/i, `error must identify preserved recovery path, got: ${msg}`);
		assert.match(msg, /manifest\.json.*(still|remain|could not be removed|unresolved)/i, `error must warn about unresolved manifest.json, got: ${msg}`);

		const stageDirs = fs.readdirSync(bundleDir).filter((name) => name.startsWith(".lh-export-stage-"));
		assert.equal(stageDirs.length, 1, `expected preserved backup dir even when manifest lstat throws, found ${JSON.stringify(stageDirs)}`);
		const backupDir = path.join(bundleDir, stageDirs[0]!, ".prev-backup");
		assert.deepEqual(fs.readFileSync(path.join(backupDir, "settings.json")), v1SettingsBytes);
		assert.deepEqual(fs.readFileSync(path.join(backupDir, "manifest.json")), v1ManifestBytes);
	});

	it("7-cwd (Re-Review 2 #3): exporting into an existing empty current working directory (--out .) succeeds without EBUSY", () => {
		const work = mkTempDir("lh-m0-07-t6-cwd-");
		const sourceDir = createLegacySource(path.join(work, "source"));
		const emptyOut = path.join(work, "empty-cwd");
		fs.mkdirSync(emptyOut, { recursive: true });

		const run = spawnSync(process.execPath, [CLI_PATH, "export", "--source", sourceDir, "--out", ".", "--json"], {
			cwd: emptyOut,
			encoding: "utf8",
			timeout: 120_000,
			windowsHide: true,
		});
		assert.equal(run.status, 0, `expected exit 0 for --out . in empty CWD; stdout=${run.stdout}\nstderr=${run.stderr}`);
		const payload = JSON.parse(run.stdout) as { bundleDir?: string; manifest?: { counts?: { chats?: number } } };
		assert.equal(path.resolve(payload.bundleDir ?? ""), path.resolve(emptyOut));
		assert.equal(payload.manifest?.counts?.chats, 2);
		assert.equal(fs.existsSync(path.join(emptyOut, "manifest.json")), true, "manifest.json must be written into CWD");
	});

	it("(a) aborts before manifest publication when .profile.lock + learnharness.db appear mid-export", () => {
		const work = mkTempDir();
		const sourceDir = createLegacySource(path.join(work, "source"));
		const bundleDir = path.join(work, "bundle");
		const before = snapshotTree(sourceDir);

		assert.throws(
			() =>
				exportProfile({
					sourceDir,
					bundleDir,
					sourceFilesRoot: path.join(sourceDir, "source-files"),
					sourceOs: "win32",
					_onBeforeFinalize: () => {
						writeLockFile(sourceDir, process.pid);
						fs.writeFileSync(path.join(sourceDir, "learnharness.db"), "raced-db");
					},
				}),
			(err) => {
				assert.ok(err instanceof ProfileLockError, `expected ProfileLockError, got ${String(err)}`);
				return true;
			},
		);
		assert.equal(fs.existsSync(path.join(bundleDir, "manifest.json")), false, "manifest must not be published");
		assert.equal(fs.existsSync(bundleDir), false, "incomplete new bundle must be removed");

		fs.rmSync(path.join(sourceDir, "learnharness.db"), { force: true });
		fs.rmSync(path.join(sourceDir, PROFILE_LOCK_FILENAME), { force: true });
		assert.deepEqual(snapshotTree(sourceDir), before, "export created/changed source files");
	});

	it("(b) aborts before manifest publication when an exported source file is mutated mid-export", () => {
		const work = mkTempDir();
		const sourceDir = createLegacySource(path.join(work, "source"));
		const bundleDir = path.join(work, "bundle");
		const before = snapshotTree(sourceDir);
		const mutatedRel = "chats/chat_win_teach_01.json";

		assert.throws(
			() =>
				exportProfile({
					sourceDir,
					bundleDir,
					sourceFilesRoot: path.join(sourceDir, "source-files"),
					sourceOs: "win32",
					_onBeforeFinalize: () => {
						fs.appendFileSync(path.join(sourceDir, ...mutatedRel.split("/")), "\n", "utf8");
					},
				}),
			(err) => assertGuard(err, "EXPORT_TOCTOU_CONFLICT"),
		);
		assert.equal(fs.existsSync(path.join(bundleDir, "manifest.json")), false, "manifest must not be published");
		assert.equal(fs.existsSync(bundleDir), false, "incomplete new bundle must be removed");

		const after = snapshotTree(sourceDir);
		assert.deepEqual(Object.keys(after).sort(), Object.keys(before).sort(), "export must not add source files");
		for (const [rel, digest] of Object.entries(after)) {
			if (rel === mutatedRel) assert.notEqual(digest, before[rel], "test mutation must change the file hash");
			else assert.equal(digest, before[rel], `export changed unrelated source file ${rel}`);
		}
	});

	it("(c) aborts before manifest publication when a new chat JSON appears mid-export", () => {
		const work = mkTempDir();
		const sourceDir = createLegacySource(path.join(work, "source"));
		const bundleDir = path.join(work, "bundle");
		const before = snapshotTree(sourceDir);
		const extraRel = "chats/chat_raced_during_export.json";

		assert.throws(
			() =>
				exportProfile({
					sourceDir,
					bundleDir,
					sourceFilesRoot: path.join(sourceDir, "source-files"),
					sourceOs: "win32",
					_onBeforeFinalize: () => {
						fs.writeFileSync(path.join(sourceDir, ...extraRel.split("/")), '{"id":"raced"}\n', "utf8");
					},
				}),
			(err) => assertGuard(err, "EXPORT_TOCTOU_CONFLICT"),
		);
		assert.equal(fs.existsSync(path.join(bundleDir, "manifest.json")), false, "manifest must not be published");
		assert.equal(fs.existsSync(bundleDir), false, "incomplete new bundle must be removed");

		const during = snapshotTree(sourceDir);
		assert.ok(Object.hasOwn(during, extraRel), "test-added file must exist");
		assert.equal(Object.keys(during).length, Object.keys(before).length + 1, "export must not add any other source file");
		fs.rmSync(path.join(sourceDir, ...extraRel.split("/")), { force: true });
		assert.deepEqual(snapshotTree(sourceDir), before, "export must leave the original source unchanged");
	});

	it("(d) aborts before manifest publication when an empty sourceDir disappears mid-export", () => {
		const work = mkTempDir();
		const source = path.join(work, "empty-source");
		fs.mkdirSync(source, { recursive: true });
		const out = path.join(work, "bundle-vanished");

		assert.throws(
			() =>
				exportProfile({
					sourceDir: source,
					bundleDir: out,
					_onBeforeFinalize: () => {
						fs.rmSync(source, { recursive: true, force: true });
					},
				}),
			(err) => assertGuard(err, "EXPORT_TOCTOU_CONFLICT"),
		);
		assert.equal(fs.existsSync(path.join(out, "manifest.json")), false);
		assert.equal(fs.existsSync(out), false);
	});

	it("(e) aborts before manifest publication on ABA read-time interleaving (pre=A, read=B, post=A)", () => {
		const work = mkTempDir();
		const source = createLegacySource(path.join(work, "source"));
		const out = path.join(work, "bundle-aba");
		const before = snapshotTree(source);

		const chatPath = fs.realpathSync(path.join(source, "chats", "chat_win_teach_01.json"));
		const origBytes = fs.readFileSync(chatPath);
		const origObj = JSON.parse(origBytes.toString("utf8")) as Record<string, unknown>;
		const transientBytes = Buffer.from(JSON.stringify({ ...origObj, title: "TRANSIENT_B_STATE" }, null, "\t") + "\n", "utf8");

		const origReadFileSync = fs.readFileSync;
		let chatReadCount = 0;
		fs.readFileSync = ((target: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
			if (typeof target === "string" && path.resolve(target).toLowerCase() === chatPath.toLowerCase()) {
				chatReadCount++;
				// 1st read = preInventory (A), 2nd read = export copy/read (transient B), 3rd read = postInventory (A)
				if (chatReadCount === 2) {
					return rest.length > 0 && rest[0] === "utf8" ? transientBytes.toString("utf8") : transientBytes;
				}
			}
			return (origReadFileSync as (...args: unknown[]) => unknown)(target, ...rest);
		}) as typeof fs.readFileSync;

		try {
			assert.throws(
				() => exportProfile({ sourceDir: source, bundleDir: out, sourceOs: "win32" }),
				(err) => assertGuard(err, "EXPORT_TOCTOU_CONFLICT"),
			);
		} finally {
			fs.readFileSync = origReadFileSync;
		}

		assert.ok(chatReadCount >= 3, `expected >= 3 reads, got ${chatReadCount}`);
		assert.equal(fs.existsSync(path.join(out, "manifest.json")), false);
		assert.equal(fs.existsSync(out), false);
		assert.deepEqual(snapshotTree(source), before, "sourceDir must stay untouched on ABA abort");
	});

	it("(f) aborts before manifest publication on ABA read-time interleaving of attachments/<id>.meta.json", () => {
		const work = mkTempDir();
		const source = createLegacySource(path.join(work, "source"));
		const out = path.join(work, "bundle-meta-aba");

		// Seed a valid attachment referenced by an existing chat
		const pngBytes = Buffer.from(
			"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=",
			"base64",
		);
		const attId = createHash("sha256").update(pngBytes).digest("hex");
		const attDir = path.join(source, "attachments", attId);
		fs.mkdirSync(attDir, { recursive: true });
		fs.writeFileSync(path.join(attDir, "dot.png"), pngBytes);
		const metaPath = path.join(source, "attachments", `${attId}.meta.json`);
		const origMeta = {
			id: attId,
			filename: "dot.png",
			mimeType: "image/png",
			sizeBytes: pngBytes.byteLength,
			createdAt: "2026-11-05T08:00:00.000Z",
		};
		fs.writeFileSync(metaPath, `${JSON.stringify(origMeta, null, "\t")}\n`, "utf8");
		const chatFile = path.join(source, "chats", "chat_win_teach_01.json");
		const chatObj = JSON.parse(fs.readFileSync(chatFile, "utf8")) as Record<string, unknown>;
		(chatObj.messages as unknown[]).push({
			role: "user",
			content: `See /api/attachments/${attId}`,
		});
		fs.writeFileSync(chatFile, `${JSON.stringify(chatObj, null, "\t")}\n`, "utf8");

		const realMetaPath = fs.realpathSync(metaPath);
		const transientMetaBytes = Buffer.from(
			`${JSON.stringify({ ...origMeta, createdAt: "2030-01-01T00:00:00.000Z" }, null, "\t")}\n`,
			"utf8",
		);
		const before = snapshotTree(source);

		const origReadFileSync = fs.readFileSync;
		let metaReadCount = 0;
		fs.readFileSync = ((target: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
			if (typeof target === "string" && path.resolve(target).toLowerCase() === realMetaPath.toLowerCase()) {
				metaReadCount++;
				// 1st read = preInventory (A), 2nd read = resolveAttachmentFile (transient B), subsequent = A
				if (metaReadCount === 2) {
					return rest.length > 0 && rest[0] === "utf8" ? transientMetaBytes.toString("utf8") : transientMetaBytes;
				}
			}
			return (origReadFileSync as (...args: unknown[]) => unknown)(target, ...rest);
		}) as typeof fs.readFileSync;

		try {
			assert.throws(
				() => exportProfile({ sourceDir: source, bundleDir: out, sourceOs: "win32" }),
				(err) => assertGuard(err, "EXPORT_TOCTOU_CONFLICT"),
			);
		} finally {
			fs.readFileSync = origReadFileSync;
		}

		assert.ok(metaReadCount >= 2, `expected >= 2 meta reads, got ${metaReadCount}`);
		assert.equal(fs.existsSync(path.join(out, "manifest.json")), false);
		assert.equal(fs.existsSync(out), false);
		assert.deepEqual(snapshotTree(source), before, "sourceDir must stay untouched on meta ABA abort");
	});

	it("exports and imports a copied v0.8 profile including Study Library folders & files cleanly and read-only", () => {
		const work = mkTempDir();
		const origSource = createLegacySource(path.join(work, "source-with-library"));
		const libFilesDir = path.join(origSource, "library", "files", "Course");
		fs.mkdirSync(libFilesDir, { recursive: true });
		const docBytes = Buffer.from("# Study Note\n\nLinear algebra basics.\n", "utf8");
		const docSha = createHash("sha256").update(docBytes).digest("hex");
		fs.writeFileSync(path.join(libFilesDir, "linear-algebra.md"), docBytes);
		const catalog = {
			version: 1,
			updatedAt: "2026-11-05T08:00:00.000Z",
			entries: [
				{
					id: "lib_d_folder123456",
					kind: "folder",
					name: "Course",
					relPath: "Course",
					parentId: null,
					diskIdentity: "999999:888888:777777",
					createdAt: "2026-11-05T08:00:00.000Z",
					updatedAt: "2026-11-05T08:00:00.000Z",
				},
				{
					id: "lib_f_keep12345678",
					kind: "file",
					name: "linear-algebra.md",
					relPath: "Course/linear-algebra.md",
					parentId: "lib_d_folder123456",
					mimeType: "text/markdown",
					sizeBytes: docBytes.byteLength,
					sha256: docSha,
					createdAt: "2026-11-05T08:00:00.000Z",
					updatedAt: "2026-11-05T08:00:00.000Z",
				},
			],
		};
		fs.writeFileSync(path.join(origSource, "library", "catalog.json"), `${JSON.stringify(catalog, null, "\t")}\n`, "utf8");

		// Documented §5.1 workflow: copy the profile to a staging folder (changes folder diskIdentity)
		const stagingCopy = path.join(work, "staging-copy");
		copyDirRecursive(origSource, stagingCopy);

		const before = snapshotTree(stagingCopy);
		const bundleDir = path.join(work, "bundle-lib");
		const exp = exportProfile({ sourceDir: stagingCopy, bundleDir, sourceOs: "win32" });
		assert.equal(fs.existsSync(path.join(bundleDir, "manifest.json")), true);
		assert.equal(fs.existsSync(path.join(bundleDir, "library", "catalog.json")), true);
		assert.equal(fs.existsSync(path.join(bundleDir, "library", "files", "lib_f_keep12345678")), true);
		assert.ok(exp.manifest.fileChecksums["library/files/lib_f_keep12345678"] === docSha);
		assert.deepEqual(snapshotTree(stagingCopy), before, "export must remain strictly read-only on copied library source");

		const targetDir = path.join(work, "target-lib");
		const imp = importProfile({ bundleDir, targetDir, dryRun: false, targetPlatform: "linux" });
		assert.equal(imp.integrity.valid, true);
		assert.equal(fs.existsSync(path.join(targetDir, "library", "files", "Course", "linear-algebra.md")), true);
		assert.deepEqual(fs.readFileSync(path.join(targetDir, "library", "files", "Course", "linear-algebra.md")), docBytes);
	});

	it("(g) aborts before manifest publication on ABA read-time interleaving of library/catalog.json", () => {
		const work = mkTempDir();
		const source = createLegacySource(path.join(work, "source-lib-aba"));
		const libFilesDir = path.join(source, "library", "files", "notes");
		fs.mkdirSync(libFilesDir, { recursive: true });
		const docBytes = Buffer.from("# Study Note\n\nCatalog ABA test.\n", "utf8");
		const docSha = createHash("sha256").update(docBytes).digest("hex");
		fs.writeFileSync(path.join(libFilesDir, "aba.md"), docBytes);
		const origCatalog = {
			version: 1,
			updatedAt: "2026-11-05T08:00:00.000Z",
			entries: [
				{
					id: "lib_f_keep12345678",
					kind: "file",
					name: "aba.md",
					relPath: "notes/aba.md",
					parentId: null,
					mimeType: "text/markdown",
					sizeBytes: docBytes.byteLength,
					sha256: docSha,
					createdAt: "2026-11-05T08:00:00.000Z",
					updatedAt: "2026-11-05T08:00:00.000Z",
				},
			],
		};
		const catalogPath = path.join(source, "library", "catalog.json");
		fs.writeFileSync(catalogPath, `${JSON.stringify(origCatalog, null, "\t")}\n`, "utf8");
		const realCatalogPath = fs.realpathSync(catalogPath);
		const before = snapshotTree(source);

		for (const [label, mutatedEntry] of [
			["transient-id", { ...origCatalog.entries[0]!, id: "lib_f_transient9999" }],
			["transient-createdAt", { ...origCatalog.entries[0]!, createdAt: "2030-01-01T00:00:00.000Z" }],
			["transient-updatedAt", { ...origCatalog.entries[0]!, updatedAt: "2030-01-01T00:00:00.000Z" }],
		] as const) {
			const transientCatalogBytes = Buffer.from(
				`${JSON.stringify({ version: 1, updatedAt: "2026-11-05T08:00:00.000Z", entries: [mutatedEntry] }, null, "\t")}\n`,
				"utf8",
			);
			const out = path.join(work, `bundle-lib-aba-${label}`);
			const origReadFileSync = fs.readFileSync;
			let catalogReadCount = 0;
			fs.readFileSync = ((target: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
				if (typeof target === "string" && path.resolve(target).toLowerCase() === realCatalogPath.toLowerCase()) {
					catalogReadCount++;
					// 1st read = preInventory (A), 2nd read = readLibraryCatalogRaw (transient B), 3rd read = postInventory (A)
					if (catalogReadCount === 2) {
						return rest.length > 0 && rest[0] === "utf8"
							? transientCatalogBytes.toString("utf8")
							: transientCatalogBytes;
					}
				}
				return (origReadFileSync as (...args: unknown[]) => unknown)(target, ...rest);
			}) as typeof fs.readFileSync;

			try {
				assert.throws(
					() => exportProfile({ sourceDir: source, bundleDir: out, sourceOs: "win32" }),
					(err) => assertGuard(err, "EXPORT_TOCTOU_CONFLICT"),
				);
			} finally {
				fs.readFileSync = origReadFileSync;
			}

			assert.ok(catalogReadCount >= 3, `expected >= 3 catalog reads for ${label}, got ${catalogReadCount}`);
			assert.equal(fs.existsSync(path.join(out, "manifest.json")), false, `manifest must not publish for ${label}`);
			assert.equal(fs.existsSync(out), false, `incomplete bundle must be removed for ${label}`);
			assert.deepEqual(snapshotTree(source), before, `sourceDir must remain untouched for ${label}`);
		}
	});

	it("exports/imports a pure v0.8 profile while the source stays strictly byte-identical", () => {
		const work = mkTempDir();
		const sourceDir = createLegacySource(path.join(work, "source"));
		const bundleDir = path.join(work, "bundle");
		const targetDir = path.join(work, "target");
		const before = snapshotTree(sourceDir);

		const exportReport = exportProfile({
			sourceDir,
			bundleDir,
			sourceFilesRoot: path.join(sourceDir, "source-files"),
			sourceOs: "win32",
		});
		assert.deepEqual(snapshotTree(sourceDir), before, "export mutated a pure v0.8 source");
		assert.equal(exportReport.manifest.counts.chats, 2);
		assert.equal(fs.existsSync(path.join(bundleDir, "manifest.json")), true);

		const dryReport = planProfileImport({ bundleDir, targetDir, targetPlatform: "linux" });
		assert.equal(dryReport.integrity.valid, true);
		assert.equal(dryReport.bytesWrittenToTarget, 0);
		assert.equal(fs.existsSync(targetDir), false, "dry-run must not create targetDir");

		const applyReport = importProfile({ bundleDir, targetDir, dryRun: false, targetPlatform: "linux" });
		assert.equal(applyReport.integrity.valid, true);
		assert.ok(applyReport.bytesWrittenToTarget > 0);
		assert.equal(fs.existsSync(path.join(targetDir, "chats", "chat_win_teach_01.json")), true);
		assert.equal(fs.existsSync(path.join(targetDir, PROFILE_LOCK_FILENAME)), false);
	});
});

describe("M0-07-T6 legacy CLI error contract", () => {
	it("exits 1 with structured --json errors for SQLite sources and locked targets", () => {
		const work = mkTempDir();
		const bundleDir = createBundle(work);

		const sqliteSource = createLegacySource(path.join(work, "sqlite-source"));
		fs.writeFileSync(path.join(sqliteSource, "learnharness.db"), "sqlite", "utf8");
		const sourceBefore = snapshotTree(sqliteSource);
		const sqliteOut = path.join(work, "sqlite-out");
		const exportRun = runCli(["export", "--source", sqliteSource, "--out", sqliteOut, "--json"]);
		assert.equal(exportRun.status, 1, `stderr: ${exportRun.stderr}`);
		assert.match(exportRun.stderr, /\[migrate-profile\]/);
		const exportPayload = JSON.parse(exportRun.stdout) as Record<string, unknown>;
		assert.equal(exportPayload.ok, false);
		assert.equal(exportPayload.code, "SQLITE_PROFILE_UNSUPPORTED");
		assert.equal(typeof exportPayload.error, "string");
		assert.match(String(exportPayload.error), /v0\.9 SQLite/);
		assert.equal(fs.existsSync(sqliteOut), false);
		assert.deepEqual(snapshotTree(sqliteSource), sourceBefore);

		const lockedTarget = path.join(work, "locked-target");
		fs.mkdirSync(lockedTarget, { recursive: true });
		const lockPath = writeLockFile(lockedTarget, process.pid);
		const targetBefore = snapshotTree(lockedTarget);
		const importRun = runCli(["import", "--bundle", bundleDir, "--target", lockedTarget, "--apply", "--json"]);
		assert.equal(importRun.status, 1, `stderr: ${importRun.stderr}`);
		assert.match(importRun.stderr, /\[migrate-profile\]/);
		const importPayload = JSON.parse(importRun.stdout) as Record<string, unknown>;
		assert.equal(importPayload.ok, false);
		assert.equal(importPayload.code, "PROFILE_LOCKED");
		assert.equal(importPayload.lockPath, lockPath);
		assert.deepEqual(snapshotTree(lockedTarget), targetBefore, "CLI must not change a locked target");
	});
});

describe("M0-07-T6 backfill-graph SQLite cutover", () => {
	it("statically uses stores.chatStore + bootstrap/close/release and never the legacy JSON chat adapter", () => {
		const source = fs.readFileSync(BACKFILL_PATH, "utf8");
		assert.match(source, /from "\.\.\/src\/server\/stores\.ts"/);
		assert.doesNotMatch(source, /from "\.\.\/src\/store\/chats\.ts"/);
		assert.match(source, /bootstrapProfileStorage/);
		assert.match(source, /closeAllAppDbs/);
		assert.match(source, /releaseAllProfileLocks/);
		assert.match(source, /stores\.chatStore/);
	});

	it("reads chats from a real SQLite-only profile and releases .profile.lock on success and error", async () => {
		const dataDir = ISOLATED_DATA_DIR;
		fs.rmSync(dataDir, { recursive: true, force: true });
		fs.mkdirSync(dataDir, { recursive: true });

		const boot = bootstrapProfileStorage(dataDir);
		assert.equal(boot.ok, true, `bootstrap failed: ${JSON.stringify(boot)}`);
		if (!boot.ok) throw new Error("unreachable");
		let chatId: string;
		try {
			const chat = stores.chatStore.createChat("Backfill SQLite Only Chat");
			chatId = chat.id;
		} finally {
			try {
				closeAllAppDbs();
			} finally {
				boot.lease.release();
				releaseAllProfileLocks();
			}
		}

		assert.equal(fs.existsSync(path.join(dataDir, "learnharness.db")), true);
		assert.equal(fs.existsSync(path.join(dataDir, "chats")), false, "SQLite-only profile must not have chats/*.json");
		assert.equal(fs.existsSync(path.join(dataDir, PROFILE_LOCK_FILENAME)), false, "bootstrap lease must be released");

		const extracted: string[] = [];
		const fakePipeline = {
			runExtraction: async (id: string) => {
				extracted.push(id);
				return { nodes: 1, chains: 0 };
			},
			importNotes: async () => ({ nodes: 0, chains: 0 }),
		};
		const createPipeline = (() => fakePipeline) as unknown as typeof createExtractionPipeline;

		await runBackfillGraph({ onlyChatId: chatId, createPipeline });
		assert.deepEqual(extracted, [chatId]);
		assert.equal(fs.existsSync(path.join(dataDir, PROFILE_LOCK_FILENAME)), false, "success must release .profile.lock");

		const failingCreatePipeline = (() => {
			throw new Error("pipeline factory boom");
		}) as unknown as typeof createExtractionPipeline;
		await assert.rejects(
			runBackfillGraph({ onlyChatId: chatId, createPipeline: failingCreatePipeline }),
			/pipeline factory boom/,
		);
		assert.equal(fs.existsSync(path.join(dataDir, PROFILE_LOCK_FILENAME)), false, "error must release .profile.lock");
	});

	it("runs directly as a subprocess: exit 0 without a stale lock, exit 1 when the profile is locked", () => {
		const dataDir = ISOLATED_DATA_DIR;
		const childEnv = { ...process.env, LH_DATA_DIR: dataDir, LH_AUTH_FILE: ISOLATED_AUTH_FILE };

		const okRun = spawnSync(process.execPath, ["--import", "tsx", BACKFILL_PATH, "nonexistent-chat-id"], {
			cwd: REPO_ROOT,
			env: childEnv,
			encoding: "utf8",
			timeout: 120_000,
		});
		assert.equal(okRun.status, 0, `stdout:\n${okRun.stdout}\nstderr:\n${okRun.stderr}`);
		assert.match(okRun.stdout, /\[backfill\] 0 chats to extract/);
		assert.equal(fs.existsSync(path.join(dataDir, PROFILE_LOCK_FILENAME)), false, "subprocess leaked .profile.lock");

		const lockPath = writeLockFile(dataDir, process.pid);
		try {
			const lockedRun = spawnSync(process.execPath, ["--import", "tsx", BACKFILL_PATH, "nonexistent-chat-id"], {
				cwd: REPO_ROOT,
				env: childEnv,
				encoding: "utf8",
				timeout: 120_000,
			});
			assert.equal(lockedRun.status, 1, `stdout:\n${lockedRun.stdout}\nstderr:\n${lockedRun.stderr}`);
			assert.match(`${lockedRun.stdout}\n${lockedRun.stderr}`, /Profile bootstrap failed/);
			assert.equal(fs.existsSync(lockPath), true, "subprocess must not remove an external lock");
		} finally {
			fs.rmSync(lockPath, { force: true });
		}
	});
});

describe("M0-07-T6 shared guard helpers", () => {
	it("assertNoProfileLockReadOnly is strictly read-only and fails on in-process leases", () => {
		const work = mkTempDir();
		const dir = path.join(work, "profile");
		const before = snapshotTree(dir);
		assertNoProfileLockReadOnly(dir);
		assert.deepEqual(snapshotTree(dir), before, "read-only guard created files");

		const lease = acquireProfileOwnerLock(dir);
		try {
			assert.throws(
				() => assertNoProfileLockReadOnly(dir),
				(err) => err instanceof ProfileLockError && err.reason === "active",
			);
		} finally {
			lease.release();
		}
		assert.deepEqual(snapshotTree(dir), {}, "guard left files behind");
	});

	it("assertLegacyProfileDirCompatible is case-insensitive on SQLite markers and read-only", () => {
		const work = mkTempDir();
		const dir = path.join(work, "profile");
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(path.join(dir, "Settings.json"), "{}\n", "utf8");
		const before = snapshotTree(dir);
		assertLegacyProfileDirCompatible(dir, "export");
		assert.deepEqual(snapshotTree(dir), before);

		if (process.platform === "win32") {
			fs.writeFileSync(path.join(dir, "LEARNHARNESS.DB"), "sqlite", "utf8");
			assert.throws(
				() => assertLegacyProfileDirCompatible(dir, "import"),
				(err) => assertGuard(err, "SQLITE_PROFILE_UNSUPPORTED"),
			);
		}
	});
});
