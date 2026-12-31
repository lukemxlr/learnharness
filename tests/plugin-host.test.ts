import { execFileSync } from "node:child_process";
import { zipSync, strToU8 } from "fflate";
import { createHash } from "node:crypto";
import { referenceTest } from "./helpers/plugin-reference.ts";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";
import type { TestContext } from "node:test";
import type { PluginHostDependencies } from "../src/server/plugin-host.ts";
import type { PluginBackendContext, PluginLearningData, PluginInference } from "../src/core/plugins.ts";
import type { PluginAgentService } from "../src/core/plugin-agents.ts";
import type { PluginWorkerService } from "../src/core/plugin-workers.ts";
import type { ServerEvent } from "../src/core/events.ts";

const TEST_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "lh-plugin-host-"));
const TEST_DATA_DIR = path.join(TEST_ROOT, "data");
fs.mkdirSync(TEST_DATA_DIR, { recursive: true });
process.env.LH_DATA_DIR = TEST_DATA_DIR;
process.env.LH_AUTH_FILE = path.join(TEST_ROOT, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { closeAllAppDbs } = await import("../src/store/sqlite/db.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
const boot = bootstrapProfileStorage(TEST_DATA_DIR);
assert.equal(boot.ok, true, "test profile bootstrap must succeed");
after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	fs.rmSync(TEST_ROOT, { recursive: true, force: true });
});

const { createPluginHost, isPluginHostError, PluginHostError } = await import("../src/server/plugin-host.ts");
const { createPluginWorkerService } = await import("../src/agent/plugin-workers.ts");
const { createPluginTaskRecordStore } = await import("../src/store/plugin-task-records.ts");

function fixture(t: TestContext) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "plugin-host-"));
	const directory = path.join(root, "plugins");
	fs.mkdirSync(directory);
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const listeners = new Set<(event: ServerEvent) => void>();
	const history: string[] = [];
	const notifications: unknown[] = [];
	let servicesCreated = 0;
	const deps: PluginHostDependencies = {
		directory, appVersion: "0.3.7",
		createServices() {
			servicesCreated++;
			return { learning: { directory: root, history } as unknown as PluginLearningData, inference: {} as PluginInference,
				agents: { dispose: async () => { history.push("agents"); } } as PluginAgentService,
				workers: { dispose: async () => { history.push("workers"); } } as PluginWorkerService,
				createBackgroundTool() { throw new Error("Unexpected background tool in host fixture"); } };
		},
		subscribeEvents(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
		onNotification: n => notifications.push(n),
	};
	const host = createPluginHost(deps);
	t.after(() => host.dispose());
	function plugin(id = "example", extra: Record<string, unknown> = {}, backend = "exports.activate = ctx => { ctx.handle('context', () => ctx); };") {
		const dir = path.join(directory, id, "dist"); fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ apiVersion: 1, id, name: id, version: "1.0.0", minAppVersion: "0.3.0", backend: "backend.cjs", ...extra }));
		fs.writeFileSync(path.join(dir, "backend.cjs"), backend);
		return dir;
	}
	return { root, directory, host, deps, plugin, history, notifications, listeners, servicesCreated: () => servicesCreated };
}
const status = (expected: number) => (e: unknown) => isPluginHostError(e) && e.status === expected;

test("host error brand is process-stable, shape-checked and rejects arbitrary numeric status", () => {
	assert.equal(isPluginHostError(new PluginHostError(404, "missing")), true);
	class OtherModuleHostError extends Error {
		constructor(public status: number, message: string) {
			super(message); Object.defineProperty(this, Symbol.for("learnharness.plugin-host-error"), { value: true });
		}
	}
	assert.equal(isPluginHostError(new OtherModuleHostError(409, "unavailable")), true);
	for (const value of [new Error("ordinary"), { status: 400, message: "unbranded" }, new PluginHostError(200, "success"), new PluginHostError(499, "not allowed"), { [Symbol.for("learnharness.plugin-host-error")]: true, status: 404, message: 42 }]) assert.equal(isPluginHostError(value), false);
});

test("factory has no IO; disabled discovery never evaluates backend; broken packages remain visible", async t => {
	const f = fixture(t);
	const absent = path.join(f.root, "absent");
	const unused = createPluginHost({ ...f.deps, directory: absent });
	assert.equal(fs.existsSync(absent), false); await unused.dispose();
	f.plugin("example", {}, "throw new Error('evaluated disabled code')");
	f.plugin("future", { apiVersion: 2 });
	const broken = f.plugin("broken"); fs.writeFileSync(path.join(broken, "manifest.json"), "{broken");
	f.plugin("newer", { minAppVersion: "1.0.0" });
	await Promise.all([f.host.initialize(), f.host.initialize()]);
	assert.equal(f.servicesCreated(), 0);
	assert.equal(f.host.list().find(p => p.id === "example")?.status, "disabled");
	assert.equal(f.host.list().filter(p => p.status === "error").length, 3);
	await f.host.setEnabled("example", true);
	assert.match(f.host.list().find(p => p.id === "example")!.error!, /evaluated disabled code/);
	assert.equal(f.history.at(-1), "agents");
});

test("native backend path/require, fresh activations, reverse cleanup, stale callbacks and unregister guards", async t => {
	const f = fixture(t);
	const dir = f.plugin("example", {}, `
		const path = require('node:path');
		const helper = require('./helper.cjs');
		exports.activate = ctx => {
			ctx.handle('context', () => ctx);
			ctx.handle('native', () => [__filename, path.basename(__dirname), helper]);
			ctx.cleanup(() => ctx.learning.history.push('first'));
			ctx.cleanup(() => ctx.learning.history.push('second'));
			ctx.events.on(() => { ctx.events.emit('seen', 'event'); throw Error('isolated'); });
			return () => ctx.learning.history.push('returned');
		};`);
	fs.writeFileSync(path.join(dir, "helper.cjs"), "module.exports = 42");
	await f.host.initialize(); await f.host.setEnabled("example", true);
	assert.deepEqual(await f.host.call("example", "native"), [fs.realpathSync(path.join(dir, "backend.cjs")), "dist", 42]);
	const old = await f.host.call("example", "context") as PluginBackendContext;
	assert.throws(() => old.handle("bad/name", () => 0), /Invalid/);
	const off = old.handle("repeat", () => 1); off();
	old.handle("repeat", () => 2); off();
	assert.equal(await f.host.call("example", "repeat"), 2);
	assert.throws(() => old.handle("repeat", () => 3), /Duplicate/);
	const capturedListener = [...f.listeners][0]!;
	capturedListener({} as ServerEvent);
	assert.equal(f.notifications.length, 1);
	await f.host.setEnabled("example", false);
	assert.equal(old.signal.aborted, true);
	assert.deepEqual(f.history, ["returned", "second", "first", "workers", "agents"]);
	assert.equal(f.listeners.size, 0);
	await assert.rejects(f.host.call("example", "repeat"), status(409));
	old.events.emit("late"); capturedListener({} as ServerEvent);
	assert.equal(f.notifications.length, 1);
	assert.throws(() => old.handle("late", () => 0), /no longer active/);
	let lateCleaned = false; old.cleanup(() => { lateCleaned = true; }); assert.equal(lateCleaned, true);
	await f.host.setEnabled("example", true);
	assert.equal(f.servicesCreated(), 2);
	assert.notEqual(await f.host.call("example", "context"), old);
	old.events.emit("late-again"); assert.equal(f.notifications.length, 1);
});

test("activation failure tears down registered resources and exposes a diagnostic", async t => {
	const f = fixture(t);
	f.plugin("example", {}, `exports.activate = ctx => {
		ctx.cleanup(() => { ctx.learning.history.push('cleanup'); throw Error('cleanup failed'); });
		ctx.events.on(() => {}); ctx.handle('orphan', () => 1); throw Error('activation failed');
	};`);
	await f.host.initialize(); await f.host.setEnabled("example", true);
	assert.equal(f.listeners.size, 0);
	assert.deepEqual(f.history, ["cleanup", "workers", "agents"]);
	assert.match(f.host.list()[0]!.error!, /activation failed.*cleanup failed/);
	assert.equal(f.host.list()[0]!.enabled, true);
	await assert.rejects(f.host.call("example", "orphan"), status(409));
});

test("activation-owned workers are interrupted after abort and never replay on re-enable", async t => {
	const f = fixture(t); f.plugin();
	const original = f.deps.createServices;
	let engineRequests = 0, releases!: () => void;
	const gate = new Promise<void>(resolve => { releases = resolve; });
	f.deps.createServices = info => {
		const services = original(info);
		const workers = createPluginWorkerService({
			store: createPluginTaskRecordStore(path.join(info.dataDirectory, "tasks")), signal: info.signal,
			engineFor: async () => { engineRequests++; await gate; throw new Error("late engine rejection"); },
		});
		const dispose = workers.dispose.bind(workers);
		workers.dispose = async () => { assert.equal(info.signal.aborted, true); f.history.push("workers-after-abort"); await dispose(); };
		return { ...services, workers };
	};
	await f.host.initialize(); await f.host.setEnabled("example", true);
	const old = await f.host.call("example", "context") as PluginBackendContext;
	old.workers.register({ id: "fixture-worker", instructions: "Offline fixture", resultSchema: { type: "null" } });
	const accepted = old.workers.start("fixture-worker", { requestId: "host-disposal", input: null, prompt: "Synthetic task", model: { provider: "faux", id: "offline" }, purpose: "background", maxTurns: 1 });
	const outcome = old.workers.wait(accepted.id);
	await new Promise<void>(resolve => setImmediate(resolve)); assert.equal(engineRequests, 1);
	await f.host.setEnabled("example", false);
	assert.equal(old.signal.aborted, true); assert.equal((await outcome).status, "interrupted");
	assert.ok(f.history.includes("workers-after-abort"));
	assert.throws(() => old.workers.start("fixture-worker", { requestId: "late", input: null, prompt: "Late", model: { provider: "faux", id: "offline" }, purpose: "background", maxTurns: 1 }), /disposed|disabled/);
	releases(); await new Promise<void>(resolve => setImmediate(resolve));
	await f.host.setEnabled("example", true);
	const current = await f.host.call("example", "context") as PluginBackendContext;
	assert.notEqual(current.workers, old.workers);
	assert.equal(current.workers.get(accepted.id).status, "interrupted");
	assert.equal(current.workers.get(accepted.id).error?.code, "interrupted");
	assert.equal(engineRequests, 1, "reactivation reads history without restarting work");
});

test("background-tool factory delegates to the activation service and rejects stale contexts", async t => {
	const f = fixture(t); f.plugin(); const original = f.deps.createServices;
	let factoryCalls = 0;
	f.deps.createServices = info => ({ ...original(info), createBackgroundTool(context, definition) {
		assert.deepEqual(context, { chatId: "synthetic", agent: "teacher" }); factoryCalls++;
		return { ...definition, execute: async () => ({ content: [{ type: "text", text: "fixture" }], details: null }) };
	} });
	await f.host.initialize(); await f.host.setEnabled("example", true);
	const ctx = await f.host.call("example", "context") as PluginBackendContext;
	const definition = { name: "fixture_background", label: "Fixture", description: "Offline fixture", parameters: { type: "object" }, workerId: "worker",
		prepare: () => ({ input: null, prompt: "Synthetic", model: { provider: "faux", id: "offline" }, maxTurns: 1 }), format: () => ({ text: "Synthetic result" }) };
	assert.equal(ctx.createBackgroundTool({ chatId: "synthetic", agent: "teacher" }, definition).name, "fixture_background");
	await f.host.setEnabled("example", false);
	assert.throws(() => ctx.createBackgroundTool({ chatId: "synthetic", agent: "teacher" }, definition), /no longer active/);
	assert.equal(factoryCalls, 1);
});

test("frontend-only assets are explicitly allowlisted, immutable by revision, and fail closed on symlinks", async t => {
	const f = fixture(t);
	const dir = f.plugin("example", { backend: undefined, main: "main.js", styles: "style.css" });
	fs.writeFileSync(path.join(dir, "main.js"), "export const version = 1");
	fs.writeFileSync(path.join(dir, "style.css"), "body{}");
	fs.writeFileSync(path.join(dir, ".env"), "SECRET");
	fs.mkdirSync(path.join(dir, "assets"));
	fs.writeFileSync(path.join(dir, "assets", "image.svg"), "<svg/>");
	fs.mkdirSync(path.join(dir, "data")); fs.writeFileSync(path.join(dir, "data", "private.json"), "{}");
	await f.host.initialize();
	assert.throws(() => f.host.asset("example", ["main.js"]), status(409));
	await f.host.setEnabled("example", true);
	assert.equal(f.servicesCreated(), 0);
	assert.equal(f.host.list()[0]!.status, "active");
	assert.match(f.host.asset("example", ["main.js"]).contentType, /javascript/);
	assert.equal(f.host.asset("example", ["assets", "image.svg"]).contentType, "image/svg+xml");
	for (const parts of [["backend.cjs"], [".env"], ["data", "private.json"], ["manifest.json"], ["assets", "..", "main.js"], ["assets/image.svg"], ["%2e%2e"], ["assets", ".env"]]) assert.throws(() => f.host.asset("example", parts));
	const revision = f.host.list()[0]!.revision;
	fs.writeFileSync(path.join(dir, "main.js"), "export const version = 2");
	await f.host.refresh();
	assert.match(f.host.list()[0]!.error!, /Restart required/);
	assert.equal(f.host.list()[0]!.revision, revision);
	assert.equal(Buffer.from(f.host.asset("example", ["main.js"]).bytes).toString(), "export const version = 1");
	fs.unlinkSync(path.join(dir, "assets", "image.svg"));
	fs.symlinkSync(path.join(dir, "data", "private.json"), path.join(dir, "assets", "image.svg"));
	assert.throws(() => f.host.asset("example", ["assets", "image.svg"]), status(404));
	fs.rmSync(path.join(dir, "assets"), { recursive: true });
	fs.symlinkSync(path.join(dir, "data"), path.join(dir, "assets"));
	assert.throws(() => f.host.asset("example", ["assets", "private.json"]), status(404));
	await f.host.setEnabled("example", false); await f.host.setEnabled("example", true);
	assert.equal(f.host.list()[0]!.status, "error");
});

test("state persistence, corrupt/future state refusal, atomic writes, and refresh discovery", async t => {
	const f = fixture(t); f.plugin();
	await Promise.all([f.host.initialize(), f.host.setEnabled("example", true), f.host.setEnabled("example", false), f.host.setEnabled("example", true)]);
	assert.equal(f.servicesCreated(), 2);
	const statePath = path.join(f.root, "plugins-state.json");
	assert.deepEqual(JSON.parse(fs.readFileSync(statePath, "utf8")), { version: 1, enabled: { example: true } });
	assert.equal(fs.readdirSync(f.root).some(p => p.endsWith(".tmp")), false);
	const restarted = createPluginHost(f.deps); t.after(() => restarted.dispose());
	await restarted.initialize(); assert.equal(restarted.list()[0]!.status, "active");
	f.plugin("new-package"); await f.host.refresh();
	assert.equal(f.host.list().find(p => p.id === "new-package")?.status, "disabled");
	for (const bad of ['{"version":2,"enabled":{}}', "{broken", '{"version":1,"enabled":{"example":"true"}}']) {
		fs.writeFileSync(statePath, bad);
		await assert.rejects(f.host.setEnabled("example", false));
		assert.equal(fs.readFileSync(statePath, "utf8"), bad);
		const broken = createPluginHost(f.deps); await assert.rejects(broken.initialize()); await broken.dispose();
		assert.equal(fs.readFileSync(statePath, "utf8"), bad);
	}
});

test("backend edits are restart-only; stale module is not replaced by refresh or toggles", async t => {
	const f = fixture(t); const dir = f.plugin();
	await f.host.initialize(); await f.host.setEnabled("example", true);
	const revision = f.host.list()[0]!.revision;
	fs.writeFileSync(path.join(dir, "backend.cjs"), "throw Error('new code must not execute')");
	await f.host.refresh();
	assert.equal(f.host.list()[0]!.revision, revision);
	assert.match(f.host.list()[0]!.error!, /Restart required/);
	assert.ok(await f.host.call("example", "context"));
	await f.host.setEnabled("example", false); await f.host.setEnabled("example", true);
	assert.equal(f.host.list()[0]!.status, "error");
	assert.match(f.host.list()[0]!.error!, /Restart required/);
});

test("dispose/disable abort cooperative pending activation and disposed host rejects all work", async t => {
	const f = fixture(t);
	f.plugin("example", {}, `exports.activate = async ctx => { ctx.handle('context', () => ctx); await new Promise(resolve => ctx.signal.addEventListener('abort', resolve, {once:true})); };`);
	await f.host.initialize();
	const enabling = f.host.setEnabled("example", true);
	// A service factory resolves the synchronization point without timing/sleeps.
	let started!: () => void;
	const startedPromise = new Promise<void>(r => { started = r; });
	const original = f.deps.createServices;
	f.deps.createServices = info => { const services = original(info); started(); return services; };
	await startedPromise;
	await Promise.all([enabling, f.host.setEnabled("example", false)]);
	assert.equal(f.host.list()[0]!.status, "disabled");
	let startedAgain!: () => void;
	const again = new Promise<void>(r => { startedAgain = r; });
	f.deps.createServices = info => { const services = original(info); startedAgain(); return services; };
	const nextEnable = f.host.setEnabled("example", true); await again;
	await Promise.all([nextEnable, f.host.dispose(), f.host.dispose()]);
	await assert.rejects(f.host.initialize(), status(503));
	await assert.rejects(f.host.refresh(), status(503));
	await assert.rejects(f.host.call("example", "context"), status(503));
	await assert.rejects(f.host.setEnabled("example", true), status(503));
	assert.throws(() => f.host.list(), status(503));
});

test("fixed dist loads only built code and keeps data and source outside the package", async t => {
	const f = fixture(t), code = f.plugin(), root = path.dirname(code);
	fs.mkdirSync(path.join(root, "src"));
	fs.writeFileSync(path.join(root, "src", "private.js"), "source, not a public asset");
	fs.writeFileSync(path.join(root, "package.json"), '{"scripts":{"build":"example"}}');
	fs.writeFileSync(path.join(root, "manifest.json"), "unbuilt source metadata is not loaded");
	fs.writeFileSync(path.join(root, "backend.cjs"), "throw Error('root code must not run')");
	fs.mkdirSync(path.join(root, "data"));
	fs.writeFileSync(path.join(root, "data", "records.json"), '{"progress":42}');
	fs.mkdirSync(path.join(code, "data"));
	fs.writeFileSync(path.join(code, "data", "records.json"), "wrong location");
	let servicePaths: { directory: string; dataDirectory: string } | undefined;
	const original = f.deps.createServices;
	f.deps.createServices = info => { servicePaths = info; return original(info); };
	await f.host.initialize(); await f.host.setEnabled("example", true);
	const ctx = await f.host.call("example", "context") as PluginBackendContext;
	assert.equal(ctx.directory, code);
	assert.equal(ctx.dataDirectory, path.join(root, "data"));
	assert.equal(servicePaths?.directory, code);
	assert.equal(servicePaths?.dataDirectory, ctx.dataDirectory);
	assert.equal(fs.readFileSync(path.join(ctx.dataDirectory, "records.json"), "utf8"), '{"progress":42}');
	const revision = f.host.list()[0]!.revision;
	fs.writeFileSync(path.join(root, "src", "private.js"), "edited source");
	fs.writeFileSync(path.join(root, "package.json"), '{"scripts":{"build":"changed"}}');
	fs.writeFileSync(path.join(root, "data", "records.json"), '{"progress":43}');
	await f.host.refresh();
	assert.equal(f.host.list()[0]!.revision, revision, "only dist contributes to the code revision");
	assert.equal(f.host.list()[0]!.error, undefined);
	for (const segments of [["src", "private.js"], ["package.json"], ["data", "records.json"], ["..", "data", "records.json"]]) {
		assert.throws(() => f.host.asset("example", segments));
	}
	fs.rmSync(code, { recursive: true });
	assert.equal(fs.readFileSync(path.join(ctx.dataDirectory, "records.json"), "utf8"), '{"progress":43}', "cleaning dist preserves user progress");
	assert.equal(fs.readFileSync(path.join(root, "src", "private.js"), "utf8"), "edited source");
});

test("root-only packages are not executed and missing builds explain the fixed dist requirement", async t => {
	const f = fixture(t), code = f.plugin(), root = path.dirname(code);
	for (const name of fs.readdirSync(code)) fs.renameSync(path.join(code, name), path.join(root, name));
	fs.rmdirSync(code);
	await f.host.initialize();
	assert.equal(f.host.list()[0]!.status, "error");
	assert.match(f.host.list()[0]!.error!, /dist\/manifest\.json/);
	await f.host.setEnabled("example", true);
	assert.equal(f.host.list()[0]!.status, "error");
	assert.equal(f.servicesCreated(), 0, "no fallback to root-level code");
	assert.equal(fs.existsSync(path.join(root, "data")), false);
});

test("an unbuilt project is discovered on its first build without a restart or registration", async t => {
	const f = fixture(t), root = path.join(f.directory, "example");
	fs.mkdirSync(path.join(root, "src"), { recursive: true });
	await f.host.initialize();
	assert.match(f.host.list()[0]!.error!, /dist\/manifest\.json/);
	await f.host.refresh();
	assert.doesNotMatch(f.host.list()[0]!.error!, /Restart required/, "no code was ever loaded");
	f.plugin();
	await f.host.refresh();
	assert.equal(f.host.list()[0]!.status, "disabled");
	assert.equal(f.host.list()[0]!.error, undefined);
	await f.host.setEnabled("example", true);
	assert.ok(await f.host.call("example", "context"));
	assert.equal(fs.existsSync(path.join(root, "data")), true);
	assert.equal(fs.existsSync(path.join(root, "dist", "data")), false);
});

test("symlinked plugin roots and build directories cannot be activated", async t => {
	for (const target of ["root", "dist"]) {
		const f = fixture(t), code = f.plugin(), root = path.dirname(code);
		const from = target === "root" ? root : code, outside = path.join(f.root, "outside");
		fs.renameSync(from, outside); fs.symlinkSync(outside, from);
		await f.host.initialize(); await f.host.setEnabled("example", true);
		assert.equal(f.host.list()[0]!.status, "error", target);
		assert.match(f.host.list()[0]!.error!, /Unsafe/, target);
		assert.equal(f.servicesCreated(), 0, target);
		assert.equal(fs.existsSync(path.join(outside, "data")), false, target);
	}
});

test("asset access rejects a plugin-root symlink introduced after discovery", async t => {
	const f = fixture(t), code = f.plugin("example", { backend: undefined, main: "main.js" }), root = path.dirname(code);
	fs.writeFileSync(path.join(code, "main.js"), "export const safe = true");
	await f.host.initialize(); await f.host.setEnabled("example", true);
	const outside = path.join(f.root, "outside"); fs.renameSync(root, outside); fs.symlinkSync(outside, root);
	assert.throws(() => f.host.asset("example", ["main.js"]), status(404));
});

test("expected transport errors are typed; arbitrary handler failures remain server exceptions", async t => {
	const f = fixture(t); f.plugin(); await f.host.initialize(); await f.host.setEnabled("example", true);
	const ctx = await f.host.call("example", "context") as PluginBackendContext;
	ctx.handle("fail", () => { throw Error("plugin failure"); });
	await assert.rejects(f.host.call("example", "fail"), e => e instanceof Error && !(e instanceof PluginHostError));
	await assert.rejects(f.host.call("missing", "context"), status(404));
	await assert.rejects(f.host.call("example", "missing"), status(404));
	await assert.rejects(f.host.call("example", "../bad"), status(400));
});

const documentResult = { name: "lesson.txt", markdown: "A local fact.", notices: [] as string[] };
const documentRequest = (signal?: AbortSignal) => {
	const form = new FormData(); form.append("file", new File([documentResult.markdown], documentResult.name));
	return new Request("http://localhost/api/plugins/example/documents/markdown", { method: "POST", body: form, signal });
};
function deferredDocument() {
	let resolve!: (value: typeof documentResult) => void;
	const promise = new Promise<typeof documentResult>(yes => { resolve = yes; });
	return { promise, resolve };
}

test("document conversion requires a live plugin before consuming the upload and does not require a backend", async t => {
	const f = fixture(t);
	const code = f.plugin("example", { backend: undefined, main: "main.js" });
	fs.writeFileSync(path.join(code, "main.js"), "export function activate() {}");
	let calls = 0;
	f.deps.convertDocument = async (request, signal) => {
		calls++; assert.equal(signal.aborted, false);
		const form = await request.formData(); assert.ok(form.get("file") instanceof File);
		return documentResult;
	};
	await f.host.initialize();
	for (const [id, expected] of [["missing", 404], ["example", 409]] as const) {
		const request = documentRequest();
		await assert.rejects(f.host.convertDocument(id, request), status(expected));
		assert.equal(request.bodyUsed, false);
	}
	assert.equal(calls, 0);
	await f.host.setEnabled("example", true);
	assert.deepEqual(await f.host.convertDocument("example", documentRequest()), documentResult);
	assert.equal(calls, 1);
	assert.equal(f.servicesCreated(), 0, "pure conversion never constructs model/graph/backend services");
	assert.equal(fs.existsSync(path.join(path.dirname(code), "data")), false, "conversion does not create plugin storage");
	assert.equal(isPluginHostError(new PluginHostError(413, "Too large")), true);
});

test("document conversion refuses failed activation and an unavailable converter without reading a body", async t => {
	const f = fixture(t); f.plugin("example", {}, "exports.activate = () => { throw Error('broken'); };");
	await f.host.initialize(); await f.host.setEnabled("example", true);
	const request = documentRequest();
	await assert.rejects(f.host.convertDocument("example", request), status(409));
	assert.equal(request.bodyUsed, false);
	f.plugin("frontend", { backend: undefined, main: "main.js" });
	fs.writeFileSync(path.join(f.directory, "frontend", "dist", "main.js"), "export function activate() {}");
	await f.host.refresh(); await f.host.setEnabled("frontend", true);
	const other = documentRequest();
	await assert.rejects(f.host.convertDocument("frontend", other), status(503));
	assert.equal(other.bodyUsed, false);
});

test("document conversion captures activation ownership and rejects stale success after disable/re-enable", async t => {
	const f = fixture(t); f.plugin();
	await f.host.initialize(); await f.host.setEnabled("example", true);
	const pending = deferredDocument();
	let captured!: AbortSignal;
	f.deps.convertDocument = async (_request, signal) => { captured = signal; return pending.promise; };
	const rejected = assert.rejects(f.host.convertDocument("example", documentRequest()), status(409));
	assert.equal(captured.aborted, false);
	await f.host.setEnabled("example", false);
	assert.equal(captured.aborted, true);
	await f.host.setEnabled("example", true);
	pending.resolve(documentResult); await rejected;
	f.deps.convertDocument = async () => documentResult;
	assert.deepEqual(await f.host.convertDocument("example", documentRequest()), documentResult);
});

test("document conversion combines request abort with activation lifetime and rejects late results", async t => {
	const f = fixture(t); f.plugin();
	await f.host.initialize(); await f.host.setEnabled("example", true);
	const caller = new AbortController(), pending = deferredDocument();
	let captured!: AbortSignal;
	f.deps.convertDocument = async (_request, signal) => { captured = signal; return pending.promise; };
	const rejected = assert.rejects(f.host.convertDocument("example", documentRequest(caller.signal)), status(409));
	caller.abort(); assert.equal(captured.aborted, true);
	pending.resolve(documentResult); await rejected;
	assert.equal(f.host.list()[0]!.status, "active");
	let called = false;
	f.deps.convertDocument = async () => { called = true; return documentResult; };
	const request = documentRequest(caller.signal);
	await assert.rejects(f.host.convertDocument("example", request), status(409));
	assert.equal(called, false); assert.equal(request.bodyUsed, false);
});

test("document conversion preserves ordinary conversion errors and host disposal invalidates in-flight work", async t => {
	const f = fixture(t); f.plugin();
	await f.host.initialize(); await f.host.setEnabled("example", true);
	const error = new PluginHostError(413, "Converted Markdown exceeds 2 MiB.");
	f.deps.convertDocument = async () => { throw error; };
	await assert.rejects(f.host.convertDocument("example", documentRequest()), e => e === error);
	const pending = deferredDocument(); let captured!: AbortSignal;
	f.deps.convertDocument = async (_request, signal) => { captured = signal; return pending.promise; };
	const rejected = assert.rejects(f.host.convertDocument("example", documentRequest()), status(503));
	await f.host.dispose(); assert.equal(captured.aborted, true);
	pending.resolve(documentResult); await rejected;
});

referenceTest("host");

function exampleRelease(version: string, id = "u62-example") {
	const repository = "local/example";
	const manifest = { apiVersion: 1, id, name: "Example", version, minAppVersion: "0.3.0", backend: "backend.cjs" };
	const zip = Buffer.from(zipSync({
		"manifest.json": strToU8(JSON.stringify(manifest)),
		"backend.cjs": strToU8(`exports.activate = ctx => { ctx.handle("version", () => "${version}"); };`),
	}));
	const sha256 = createHash("sha256").update(zip).digest("hex");
	const selection = { id, repository, version, sha256 };
	const release = { ...manifest, sha256, tag: version, asset: "plugin.zip", publishedAt: "2026-01-01T00:00:00Z" };
	const fetcher: typeof fetch = async url => String(url).endsWith(".json")
		? Response.json({ schemaVersion: 1, plugins: [{ id, repository, name: "Example", description: "Test", author: "Local", releases: [release] }] })
		: new Response(new Uint8Array(zip));
	return { selection, fetcher };
}

test("C11 safe mode requires explicit deactivation before a catalog update", async t => {
	const f = fixture(t);
	const first = exampleRelease("1.0.0"), second = exampleRelease("1.1.0");
	const { id } = first.selection;
	const signal = new AbortController().signal;
	await f.host.changeCatalog({ action: "install", ...first.selection }, signal, first.fetcher);
	await f.host.setEnabled(id, true);
	const update = { action: "update" as const, ...second.selection, revision: f.host.list()[0]!.revision };
	await f.host.dispose();
	const safe = createPluginHost({ ...f.deps, safeMode: true });
	t.after(() => safe.dispose());
	await safe.initialize();
	await assert.rejects(safe.changeCatalog(update, signal, second.fetcher), /Disable the plugin/);
	await safe.dispose();
	const normal = createPluginHost(f.deps);
	t.after(() => normal.dispose());
	await normal.initialize();
	assert.equal(normal.list()[0]?.enabled, true);
	assert.equal(await normal.call(id, "version"), "1.0.0");
	await normal.dispose();
	const retry = createPluginHost({ ...f.deps, safeMode: true });
	t.after(() => retry.dispose());
	await retry.initialize();
	await retry.setEnabled(id, false);
	await retry.changeCatalog(update, signal, second.fetcher);
});

test("C11 rollback is offline, version-bound, disabled and preserves plugin data", async t => {
	const f = fixture(t);
	const first = exampleRelease("1.0.0"), second = exampleRelease("1.1.0");
	const { id, repository } = first.selection;
	const signal = new AbortController().signal;
	await f.host.changeCatalog({ action: "install", ...first.selection }, signal, first.fetcher);
	const initial = f.host.list()[0]!;
	const data = path.join(f.directory, id, "data");
	fs.mkdirSync(data, { recursive: true });
	fs.writeFileSync(path.join(data, "notes.txt"), "keep");
	await f.host.changeCatalog({ action: "update", ...second.selection, revision: initial.revision }, signal, second.fetcher);
	await f.host.dispose();
	const stateFile = path.resolve(f.directory, "..", "plugins-state.json");
	const state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
	state.enabled[id] = true;
	fs.writeFileSync(stateFile, JSON.stringify(state));
	const host = createPluginHost({ ...f.deps, safeMode: true });
	t.after(() => host.dispose());
	await host.initialize();
	const current = host.list()[0]!;
	assert.equal(current.pausedBySafeMode, true);
	assert.equal(current.previousVersion, "1.0.0");
	const offline = async () => { throw new Error("unexpected network"); };
	const restore = { action: "rollback" as const, id, repository, version: "1.0.0", revision: current.revision };
	await assert.rejects(host.changeCatalog({ ...restore, revision: initial.revision }, signal, offline));
	await assert.rejects(host.changeCatalog({ ...restore, version: "0.9.0" }, signal, offline));
	const root = path.join(f.directory, id);
	const slot = fs.readdirSync(root).find(name => name.startsWith(".lh-previous-"))!;
	const file = path.join(root, slot, "dist", "manifest.json");
	const original = fs.readFileSync(file);
	fs.appendFileSync(file, " ");
	await assert.rejects(host.changeCatalog(restore, signal, offline));
	assert.equal(host.list()[0]?.revision, current.revision);
	fs.writeFileSync(file, original);
	await host.changeCatalog(restore, signal, offline);
	await host.dispose();
	const next = createPluginHost(f.deps);
	t.after(() => next.dispose());
	await next.initialize();
	assert.equal(next.list()[0]?.revision, initial.revision);
	assert.equal(next.list()[0]?.enabled, false);
	assert.equal(next.list()[0]?.previousVersion, undefined);
	assert.equal(fs.readFileSync(path.join(data, "notes.txt"), "utf8"), "keep");
	await next.setEnabled(id, true);
	assert.equal(await next.call(id, "version"), "1.0.0");
});

test("catalog keeps installs off, preserves the running build on cancellation and retains data after removal", async t => {
	const f = fixture(t);
	const first = exampleRelease("1.0.0"), second = exampleRelease("1.1.0");
	const { id } = first.selection;
	const signal = new AbortController().signal;
	await f.host.initialize();
	await f.host.changeCatalog({ action: "install", ...first.selection }, signal, first.fetcher);
	const installed = f.host.list()[0]!;
	assert.equal(installed.enabled, false);
	assert.equal(installed.repository, first.selection.repository);
	assert.equal(f.servicesCreated(), 0);
	await f.host.setEnabled(id, true);
	assert.equal(await f.host.call(id, "version"), "1.0.0");
	const data = path.join(f.directory, id, "data", "note.txt");
	fs.mkdirSync(path.dirname(data), { recursive: true });
	fs.writeFileSync(data, "keep");
	const update = { action: "update" as const, ...second.selection, revision: installed.revision };
	const abort = new AbortController();
	await assert.rejects(f.host.changeCatalog(update, abort.signal, async (url, init) => {
		const response = await second.fetcher(url, init);
		if (String(url).endsWith(".zip")) abort.abort();
		return response;
	}), /abort/i);
	assert.equal(abort.signal.aborted, true);
	assert.equal(await f.host.call(id, "version"), "1.0.0");
	await f.host.setEnabled(id, false);
	await assert.rejects(f.host.changeCatalog(update, signal, async (url, init) =>
		String(url).endsWith(".zip") ? new Response("changed") : second.fetcher(url, init)), /checksum/);
	assert.equal(f.host.list()[0]?.revision, installed.revision);
	await f.host.changeCatalog(update, signal, second.fetcher);
	await assert.rejects(f.host.setEnabled(id, true), /restart/i);
	await f.host.dispose();
	const restarted = createPluginHost(f.deps);
	t.after(() => restarted.dispose());
	await restarted.initialize();
	const current = restarted.list()[0]!;
	assert.equal(current.enabled, false);
	assert.equal(current.manifest?.version, "1.1.0");
	await assert.rejects(restarted.setEnabled(id, true), /restart/i);
	await restarted.dispose();
	// Only a fresh process unloads the old native CommonJS module.
	execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
		import assert from "node:assert/strict";
		import { createPluginHost } from "./src/server/plugin-host.ts";
		const host = createPluginHost({ directory: process.argv[1], appVersion: "0.3.7",
			createServices: () => ({ agents: { dispose() {} }, workers: { dispose() {} } }) });
		await host.initialize();
		const id = process.argv[2];
		await host.setEnabled(id, true);
		assert.equal(await host.call(id, "version"), "1.1.0");
		await host.setEnabled(id, false);
		const remove = { action: "remove", id, repository: "local/example", revision: host.list()[0].revision };
		const offline = async () => { throw new Error("Removal must be offline"); };
		await assert.rejects(host.changeCatalog({ ...remove, revision: process.argv[3] }, new AbortController().signal, offline));
		await host.changeCatalog(remove, new AbortController().signal, offline);
		assert.equal(host.list().length, 0);
		await host.dispose();
	`, f.directory, id, installed.revision], { timeout: 60000 });
	assert.equal(fs.readFileSync(data, "utf8"), "keep");
	assert.equal(fs.existsSync(path.join(f.directory, id, "dist")), false);
});

test("catalog cannot overwrite a local or Core plugin or a locally changed build", async t => {
	const f = fixture(t);
	const local = f.plugin("local");
	const core = f.plugin("builtin");
	const host = createPluginHost({ ...f.deps, core: { ids: ["builtin"], directory: path.join(f.root, "core"), dataDirectory: path.join(f.root, "data") } });
	t.after(() => host.dispose());
	await host.initialize();
	const signal = new AbortController().signal;
	for (const id of ["local", "builtin"]) {
		const pkg = exampleRelease("1.0.0", id);
		await assert.rejects(host.changeCatalog({ action: "install", ...pkg.selection }, signal, pkg.fetcher));
	}
	for (const dir of [local, core]) assert.ok(fs.existsSync(path.join(dir, "backend.cjs")));
	const first = exampleRelease("1.0.0"), second = exampleRelease("2.0.0");
	await host.changeCatalog({ action: "install", ...first.selection }, signal, first.fetcher);
	const { id } = first.selection;
	const revision = host.list().find(row => row.id === id)!.revision;
	const edit = path.join(f.directory, id, "dist", "extra.txt");
	fs.writeFileSync(edit, "local edit");
	await assert.rejects(host.changeCatalog({ action: "update", ...second.selection, revision }, signal, second.fetcher));
	await assert.rejects(host.changeCatalog({ action: "remove", ...first.selection, revision }, signal, first.fetcher));
	assert.equal(fs.readFileSync(edit, "utf8"), "local edit");
});

test("cold start restores the previous attested dist after an interrupted swap and refuses ambiguous files", async t => {
	const f = fixture(t);
	const first = exampleRelease("1.0.0");
	const { id } = first.selection;
	await f.host.initialize();
	await f.host.changeCatalog({ action: "install", ...first.selection }, new AbortController().signal, first.fetcher);
	await f.host.dispose();
	const dist = path.join(f.directory, id, "dist");
	const stage = fs.mkdtempSync(path.join(f.directory, ".catalog-stage-"));
	const candidate = path.join(stage, id, "dist");
	fs.cpSync(dist, candidate, { recursive: true });
	fs.writeFileSync(path.join(candidate, "backend.cjs"), "throw new Error('never load')");
	fs.renameSync(dist, path.join(stage, "old-dist"));
	fs.cpSync(candidate, dist, { recursive: true });
	const recovered = createPluginHost(f.deps);
	t.after(() => recovered.dispose());
	await recovered.initialize();
	assert.equal(recovered.list()[0]?.status, "disabled");
	assert.match(fs.readFileSync(path.join(dist, "backend.cjs"), "utf8"), /1\.0\.0/);
	assert.equal(fs.existsSync(stage), false);
	await recovered.dispose();
	const unknown = fs.mkdtempSync(path.join(f.directory, ".catalog-stage-"));
	fs.cpSync(dist, path.join(unknown, id, "dist"), { recursive: true });
	fs.cpSync(dist, path.join(unknown, "old-dist"), { recursive: true });
	fs.writeFileSync(path.join(dist, "backend.cjs"), "local change");
	const blocked = createPluginHost(f.deps);
	t.after(() => blocked.dispose());
	await blocked.initialize();
	assert.equal(blocked.list()[0]?.status, "error");
	assert.equal(fs.readFileSync(path.join(dist, "backend.cjs"), "utf8"), "local change");
	assert.equal(fs.existsSync(unknown), true);
});
