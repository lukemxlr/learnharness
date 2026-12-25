import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buildAbortSteer, buildSubagentSteer, type LhMessage } from "../src/core/index.ts";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-u82-dispatch-"));
process.env.LH_DATA_DIR = TMP_DATA;
process.env.LH_AUTH_FILE = path.join(TMP_DATA, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}\n");

const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { closeAllAppDbs } = await import("../src/store/sqlite/db.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
const boot = bootstrapProfileStorage(TMP_DATA);
assert.equal(boot.ok, true, "bootstrap must succeed");

after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
});

describe("U8.2: finished background agents on reopen/missing job (#1511, #1514) and session seed (#1662)", () => {
	it("readDispatchJobStatuses seeds terminal statuses from SQLite without mutating or respawning jobs (#1511)", async () => {
		const server = await import("../src/server/index.ts");
		assert.equal(typeof server.readDispatchJobStatuses, "function", "readDispatchJobStatuses must be exported");
		const chat = server.stores.chatStore.createChat("Dispatch seed");
		const job = server.stores.jobStore.createJob({
			kind: "research",
			chatId: chat.id,
			toolCallId: "tc_research_1",
			input: { topic: "secret large input not for page seed" },
		});
		server.stores.jobStore.updateJob(job.id, {
			status: "done",
			activity: "done",
			result: { brief: "Huge brief not for page seed", sources: [] },
		});

		const statuses = server.readDispatchJobStatuses(chat.id);
		assert.equal(statuses.length, 1);
		assert.equal(statuses[0]!.toolCallId, "tc_research_1");
		assert.equal(statuses[0]!.status, "done");
		assert.equal("result" in (statuses[0] as Record<string, unknown>), false, "seed omits heavy job results");
		assert.equal("input" in (statuses[0] as Record<string, unknown>), false, "seed omits heavy job inputs");
	});

	it("savedDispatchReturns settles finished/failed/aborted cards from canonical transcript when job records are missing (#1514)", async () => {
		const jobsCtx = await import("../components/jobs-context.ts");
		assert.equal(typeof jobsCtx.savedDispatchReturns, "function", "savedDispatchReturns must be exported");
		const { DispatchCard } = await import("../components/artifacts/dispatch-card.tsx");

		const doneCall: LhMessage = {
			id: "m1", role: "assistant", api: "openai-responses", model: "m", provider: "openai",
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			stopReason: "toolUse", timestamp: 1,
			content: [
				{ type: "toolCall", id: "tc_done", name: "research", arguments: { query: "q1" } },
				{ type: "toolCall", id: "tc_aborted", name: "demo", arguments: { topic: "t1" } },
				{ type: "toolCall", id: "tc_unknown", name: "pdf", arguments: { path: "a.pdf" } },
			],
		};
		const doneAck: LhMessage = {
			id: "m2", role: "toolResult", toolCallId: "tc_done", toolName: "research",
			content: [{ type: "text", text: "Dispatched (job job_done)." }], details: "Dispatched (job job_done).", isError: false, timestamp: 2,
		};
		const abortAck: LhMessage = {
			id: "m3", role: "toolResult", toolCallId: "tc_aborted", toolName: "demo",
			content: [{ type: "text", text: "Dispatched (job job_abort)." }], details: "Dispatched (job job_abort).", isError: false, timestamp: 3,
		};
		const doneSteer = buildSubagentSteer(
			{ id: "job_done", kind: "research", toolCallId: "tc_done" },
			{ brief: "Research complete", sources: [] },
		);
		const abortSteer = buildAbortSteer({ id: "job_abort", kind: "demo", toolCallId: "tc_aborted" });

		const returns = jobsCtx.savedDispatchReturns([doneCall, doneAck, abortAck, doneSteer, abortSteer]);
		assert.deepEqual(returns.get("tc_done"), { kind: "research", outcome: "done" });
		assert.deepEqual(returns.get("tc_aborted"), { kind: "demo", outcome: "error" });
		assert.equal(returns.get("tc_unknown"), undefined);

		const htmlDone = renderToStaticMarkup(
			createElement(
				jobsCtx.JobsContext.Provider,
				{ value: [] },
				createElement(
					jobsCtx.SavedDispatchReturnsContext.Provider,
					{ value: returns },
					createElement(DispatchCard, { toolCallId: "tc_done", kind: "research" }),
				),
			),
		);
		assert.match(htmlDone, /data-testid="dispatch-settled"/);
		assert.match(htmlDone, /finished/);
		assert.doesNotMatch(htmlDone, /Dispatched/);

		const htmlUnknown = renderToStaticMarkup(
			createElement(
				jobsCtx.JobsContext.Provider,
				{ value: [] },
				createElement(
					jobsCtx.SavedDispatchReturnsContext.Provider,
					{ value: returns },
					createElement(DispatchCard, { toolCallId: "tc_unknown", kind: "pdf" }),
				),
			),
		);
		assert.match(htmlUnknown, /data-testid="dispatch-unavailable"/);
		assert.match(htmlUnknown, /Status unavailable/);
		assert.doesNotMatch(htmlUnknown, /Dispatched/);
	});

	it("serializeSessionSeed / parseSessionSeed preserve exact JSON values across React Flight (#1662)", async () => {
		const mod = await import("../components/session-seed.ts");
		const payload = {
			messages: [{ id: "m1", role: "user", content: "Überprüfung — €100", timestamp: 1796716800000 }] as LhMessage[],
			jobs: [{ id: "j1", kind: "research" as const, toolCallId: "tc1", status: "done" as const, activity: "", createdAt: "2026-12-20T00:00:00Z" }],
		};
		const encoded = mod.serializeSessionSeed(payload);
		assert.equal(typeof encoded, "string");
		assert.deepEqual(mod.parseSessionSeed(encoded), payload);
	});
});
