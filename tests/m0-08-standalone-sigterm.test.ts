import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { describe, it, type TestContext } from "node:test";

const REPO = path.resolve(import.meta.dirname, "..");
// The full suite also rebuilds .next in T7. Its caller supplies an immutable copy
// of the real curated bundle so these servers never race that build's output.
const STANDALONE = process.env.LH_SIGTERM_STANDALONE_DIR ?? path.join(REPO, ".next/standalone");
const EXIT_BUDGET_MS = 20_000;

// Test-only queue barrier: the HTTP handler still performs real bundled admission,
// tracking, continuation and SQLite commit. No production function is replaced.
const BARRIER_PRELOAD = String.raw`
const fs = require("node:fs");
const path = require("node:path");
let release;
process.on("message", (msg) => {
  if (msg.type === "test:arm") {
    const queues = globalThis.__lhSerialWorkQueues_v1 ??= new Map();
    const previous = queues.get("learner") ?? Promise.resolve();
    const barrier = new Promise((resolve) => { release = resolve; });
    queues.set("learner", previous.then(() => barrier));
    const set = queues.set;
    queues.set = function (name, value) {
      const result = set.call(this, name, value);
      if (name === "learner") {
        queues.set = set;
        process.send({ type: "test:admitted", active: globalThis.__lhActiveLocalWorkCount_v1 });
      }
      return result;
    };
    process.send({ type: "test:armed" });
  }
  if (msg.type === "test:release") release();
});
process.on("SIGTERM", () => {
  setImmediate(() => process.send({
    type: "test:signal-observed",
    active: globalThis.__lhActiveLocalWorkCount_v1,
    locked: fs.existsSync(path.join(process.env.LH_DATA_DIR, ".profile.lock"))
  }));
});
`;

async function within<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			promise,
			new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(label)), ms); }),
		]);
	} finally {
		clearTimeout(timer);
	}
}

async function freePort(): Promise<number> {
	const server = createServer();
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", resolve);
	});
	const address = server.address();
	assert.ok(address && typeof address === "object");
	await new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
	return address.port;
}

async function json(url: string, init?: RequestInit, timeoutMs = 30_000) {
	const response = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
	return { status: response.status, body: await response.json() };
}

function fixture(t: TestContext) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-m0-08-sigterm-"));
	const data = path.join(root, "profile");
	fs.mkdirSync(data);
	const auth = path.join(root, "auth.json");
	fs.writeFileSync(auth, "{}\n");
	const children = new Set<ChildProcess>();
	t.after(async () => {
		for (const child of children) {
			if (child.exitCode !== null || child.signalCode !== null) continue;
			const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
			child.kill("SIGKILL");
			await within(exited, 5_000, "failed to reap standalone child");
		}
		fs.rmSync(root, { recursive: true, force: true });
	});
	return { root, data, auth, children };
}

async function start(f: ReturnType<typeof fixture>, barrier = false) {
	const serverFile = path.join(STANDALONE, "server.js");
	assert.ok(fs.existsSync(serverFile), "run npm run build and node scripts/build-server.mjs first");
	const preload = path.join(f.root, "barrier.cjs");
	if (barrier) fs.writeFileSync(preload, BARRIER_PRELOAD);
	const port = await freePort();
	let logs = "";
	const messages: Array<Record<string, unknown>> = [];
	const child = spawn(process.execPath, [...(barrier ? ["--require", preload] : []), serverFile], {
		cwd: STANDALONE,
		env: {
			...process.env,
			NODE_ENV: "production", HOSTNAME: "127.0.0.1", PORT: String(port),
			NEXT_MANUAL_SIG_HANDLE: "",
			LH_DATA_DIR: f.data, LH_AUTH_FILE: f.auth,
		},
		stdio: ["ignore", "pipe", "pipe", "ipc"],
	});
	f.children.add(child);
	child.stdout?.on("data", (chunk) => { logs = (logs + chunk).slice(-16_000); });
	child.stderr?.on("data", (chunk) => { logs = (logs + chunk).slice(-16_000); });
	child.on("message", (msg) => { messages.push(msg as Record<string, unknown>); });
	const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
		child.once("error", reject);
		child.once("exit", (code, signal) => resolve({ code, signal }));
	});
	const url = `http://127.0.0.1:${port}`;
	const deadline = Date.now() + 90_000;
	while (true) {
		assert.equal(child.exitCode, null, logs);
		assert.equal(child.signalCode, null, logs);
		try {
			const health = await json(`${url}/api/health`);
			if (health.status === 200) {
				assert.deepEqual(health.body, { ok: true });
				break;
			}
			assert.equal(health.body.retryable, true, JSON.stringify(health.body));
		} catch (error) {
			if (!(error instanceof TypeError)) throw error;
		}
		assert.ok(Date.now() < deadline, `standalone readiness timed out\n${logs}`);
		await delay(50);
	}
	assert.ok(fs.existsSync(path.join(f.data, ".profile.lock")));
	assert.ok(fs.existsSync(path.join(f.data, "learnharness.db")));
	async function message(type: string) {
		return within((async () => {
			while (true) {
				const msg = messages.find((m) => m.type === type);
				if (msg) return msg;
				assert.equal(child.exitCode, null, `exit before ${type}\n${logs}`);
				assert.equal(child.signalCode, null, `signal exit before ${type}\n${logs}`);
				await delay(10);
			}
		})(), 5_000, `missing ${type}\n${logs}`);
	}
	return { child, url, exited, message, logs: () => logs };
}

async function cleanExit(server: Awaited<ReturnType<typeof start>>, data: string, signalledAt: number) {
	const result = await within(server.exited, EXIT_BUDGET_MS - (Date.now() - signalledAt), `SIGTERM exceeded 20s\n${server.logs()}`);
	assert.deepEqual(result, { code: 0, signal: null }, server.logs());
	assert.ok(Date.now() - signalledAt <= EXIT_BUDGET_MS);
	assert.equal(fs.existsSync(path.join(data, ".profile.lock")), false, "owner lock must be released before exit");
	const { DatabaseSync } = await import("node:sqlite");
	const db = new DatabaseSync(path.join(data, "learnharness.db"), { readOnly: true });
	try {
		assert.equal(db.prepare("PRAGMA integrity_check").get()?.integrity_check, "ok");
	} finally {
		db.close();
	}
	console.log(`[M0-08-T3] SIGTERM exit=0 in ${Date.now() - signalledAt}ms; lock released; integrity_check=ok`);
}

describe("M0-08-T3 real standalone SIGTERM", { skip: process.platform === "win32" }, () => {
	it("A: persists an HTTP write, exits 0, releases the lock and restarts immediately", { timeout: 180_000 }, async (t) => {
		const f = fixture(t);
		const first = await start(f);
		const created = await json(`${first.url}/api/chats`, {
			method: "POST", headers: { "content-type": "application/json" },
			body: JSON.stringify({ title: "SIGTERM persistent chat" }),
		});
		assert.equal(created.status, 200);
		assert.equal(typeof created.body.id, "string");
		const signalledAt = Date.now();
		assert.ok(first.child.kill("SIGTERM"));
		await cleanExit(first, f.data, signalledAt);
		const second = await start(f);
		const read = await json(`${second.url}/api/chats`);
		assert.equal(read.status, 200);
		assert.ok(read.body.chats.some((c: { id: string; title: string }) => c.id === created.body.id && c.title === "SIGTERM persistent chat"));
		const stoppedAt = Date.now();
		second.child.kill("SIGTERM");
		await cleanExit(second, f.data, stoppedAt);
	});

	it("B: closes admission with 503 while an admitted queue write drains across SIGTERM", { timeout: 180_000 }, async (t) => {
		const f = fixture(t);
		const first = await start(f, true);
		assert.equal((await json(`${first.url}/api/chats`)).status, 200);
		const created = await json(`${first.url}/api/learner/competencies`, {
			method: "POST", headers: { "content-type": "application/json" },
			body: JSON.stringify({ subject: "Systems", title: "SIGTERM queued competency" }),
		});
		assert.equal(created.status, 201);
		const id = created.body.competency.id;
		const source = await json(`${first.url}/api/learner/competencies`, {
			method: "POST", headers: { "content-type": "application/json" },
			body: JSON.stringify({ subject: "Systems", title: "SIGTERM merged alias" }),
		});
		assert.equal(source.status, 201);
		first.child.send({ type: "test:arm" });
		await first.message("test:armed");
		const write = json(`${first.url}/api/learner/competencies/merge`, {
			method: "POST", headers: { "content-type": "application/json" },
			body: JSON.stringify({ sourceIds: [source.body.competency.id], targetId: id }),
		}).then((result) => ({ result }), (error: unknown) => ({ error }));
		const admitted = await first.message("test:admitted");
		assert.equal(admitted.active, 1, "the real HTTP work must be admitted and tracked before SIGTERM");
		const signalledAt = Date.now();
		assert.ok(first.child.kill("SIGTERM"));
		const observed = await first.message("test:signal-observed");
		assert.equal(observed.active, 1);
		assert.equal(observed.locked, true);
		t.diagnostic(`barrier: admitted=${admitted.active}; after OS SIGTERM active=${observed.active}, locked=${observed.locked}`);
		const refusalAt = Date.now();
		const refused = await json(`${first.url}/api/chats`, {
			method: "POST", headers: { "content-type": "application/json" },
			body: JSON.stringify({ title: "MUST NOT BE ADMITTED" }),
		}, 2_000).catch((error: unknown) => {
			throw new Error("new HTTP admission after SIGTERM must return 503 while the admitted write is paused", { cause: error });
		});
		assert.equal(refused.status, 503);
		assert.ok(Date.now() - refusalAt < 2_000, "admission must reject without waiting for the queue barrier");
		t.diagnostic(`new admission: HTTP 503 in ${Date.now() - refusalAt}ms while barrier remains closed`);
		assert.equal(first.child.exitCode, null);
		assert.equal(fs.existsSync(path.join(f.data, ".profile.lock")), true);
		first.child.send({ type: "test:release" });
		await cleanExit(first, f.data, signalledAt);
		// Exit can close the HTTP response after the commit. The required safe
		// boundary is verified below through the restarted server's persisted state.
		const outcome = await write;
		if ("result" in outcome) {
			assert.equal(outcome.result.status, 200);
			assert.ok(outcome.result.body.competency.aliases.includes("SIGTERM merged alias"));
		} else {
			assert.ok(outcome.error instanceof TypeError, String(outcome.error));
		}
		const second = await start(f);
		const read = await json(`${second.url}/api/learner/competencies`);
		assert.equal(read.status, 200);
		assert.ok(read.body.competencies.some((c: { id: string; aliases: string[] }) => c.id === id && c.aliases.includes("SIGTERM merged alias")));
		assert.equal(read.body.competencies.some((c: { id: string }) => c.id === source.body.competency.id), false);
		const chats = await json(`${second.url}/api/chats`);
		assert.equal(chats.status, 200);
		assert.equal(chats.body.chats.some((c: { title: string }) => c.title === "MUST NOT BE ADMITTED"), false);
		const stoppedAt = Date.now();
		second.child.kill("SIGTERM");
		await cleanExit(second, f.data, stoppedAt);
	});
});
