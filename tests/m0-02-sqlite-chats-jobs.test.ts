import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";

const JSON_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-m0-02-json-"));
process.env.LH_DATA_DIR = JSON_DATA_DIR;

import { CURRENT_CHAT_VERSION, type ChatRecord, type ExtractionRunUsage, type PlanTree, type SideChatThread, type TurnUsage } from "../src/core/contracts.ts";
import { subscribe, type ServerEvent } from "../src/core/events.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import type { ChatStore, JobStore } from "../src/core/ports.ts";

const { chatStore: jsonChatStore } = await import("../src/store/chats.ts");
const { jobStore: jsonJobStore } = await import("../src/store/jobs.ts");
const { closeAllAppDbs, getAppDb } = await import("../src/store/sqlite/db.ts");
const { createSqliteChatStore } = await import("../src/store/sqlite/chats.ts");
const { createSqliteJobStore } = await import("../src/store/sqlite/jobs.ts");
const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");

const tempDirs: string[] = [JSON_DATA_DIR];
const bootstrappedDirs = new Set<string>();

function ensureProfileBootstrapped(dir: string): void {
	if (bootstrappedDirs.has(dir)) return;
	const result = bootstrapProfileStorage(dir);
	assert.equal(result.ok, true, result.ok ? "" : `bootstrap failed (${result.code}): ${result.error}`);
	if (result.ok) result.lease.release();
	bootstrappedDirs.add(dir);
}

function makeTempDir(prefix = "lh-m0-02-sqlite-"): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	ensureProfileBootstrapped(dir);
	return dir;
}

function resetJsonDir(): void {
	fs.rmSync(path.join(JSON_DATA_DIR, "chats"), { recursive: true, force: true });
	fs.rmSync(path.join(JSON_DATA_DIR, "jobs"), { recursive: true, force: true });
}

function captureEvents(fn: () => void): ServerEvent[] {
	const events: ServerEvent[] = [];
	const off = subscribe((ev) => events.push(ev));
	try {
		fn();
	} finally {
		off();
	}
	return events;
}

function sleepSync(ms: number): void {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		/* deterministic timestamp separation */
	}
}

function makeProbeDoneAndDanglingQuizMessages(): LhMessage[] {
	const now = Date.now();
	return [
		{
			id: "m_1",
			role: "assistant",
			content: [
				{ type: "toolCall", id: "tc_probe_done", name: "probe_done", arguments: { summary: "ready" } },
			],
			api: "openai-responses",
			provider: "openai",
			model: "test",
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			stopReason: "toolUse",
			timestamp: now,
		},
		{
			id: "m_2",
			role: "toolResult",
			toolCallId: "tc_probe_done",
			toolName: "probe_done",
			content: [{ type: "text", text: "ok" }],
			isError: false,
			timestamp: now + 1,
		},
		{
			id: "m_3",
			role: "assistant",
			content: [
				{
					type: "toolCall",
					id: "tc_quiz_1",
					name: "quiz",
					arguments: {
						nodeId: "n1",
						question: "What is 2+2?",
						options: [{ label: "3" }, { label: "4" }],
						correctAnswer: "4",
						explanation: "2+2=4",
					},
				},
			],
			api: "openai-responses",
			provider: "openai",
			model: "test",
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			stopReason: "toolUse",
			timestamp: now + 2,
		},
	] as unknown as LhMessage[];
}

function makeActiveProblemMessages(): LhMessage[] {
	const now = Date.now();
	return [
		{
			role: "assistant",
			content: [
				{
					type: "toolCall",
					id: "tc_prob_1",
					name: "problem",
					arguments: { prompt: "Solve x+1=2", modelSolution: "x=1", mode: "recall" },
				},
			],
			api: "openai-responses",
			provider: "openai",
			model: "test",
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			stopReason: "toolUse",
			timestamp: now,
		},
		{
			role: "toolResult",
			toolCallId: "tc_prob_1",
			toolName: "problem",
			content: [{ type: "text", text: "posed" }],
			isError: false,
			timestamp: now + 1,
		},
	] as unknown as LhMessage[];
}

interface BackendFixture {
	name: "json" | "sqlite";
	setup: () => {
		chatStore: ChatStore;
		jobStore: JobStore;
		seedFutureVersionChat: (id: string) => void;
	};
}

const backends: BackendFixture[] = [
	{
		name: "json",
		setup: () => {
			resetJsonDir();
			return {
				chatStore: jsonChatStore,
				jobStore: jsonJobStore,
				seedFutureVersionChat: (id: string) => {
					const dir = path.join(JSON_DATA_DIR, "chats");
					fs.mkdirSync(dir, { recursive: true });
					const now = new Date().toISOString();
					fs.writeFileSync(
						path.join(dir, `${id}.json`),
						JSON.stringify({
							id,
							version: CURRENT_CHAT_VERSION + 1,
							title: "Future Chat",
							createdAt: now,
							updatedAt: now,
							messages: [],
						}),
						"utf8",
					);
				},
			};
		},
	},
	{
		name: "sqlite",
		setup: () => {
			const dir = makeTempDir();
			return {
				chatStore: createSqliteChatStore(dir),
				jobStore: createSqliteJobStore(dir),
				seedFutureVersionChat: (id: string) => {
					const db = getAppDb(dir);
					const now = new Date().toISOString();
					db.prepare(
						"INSERT INTO chats (id, version, title, kind, created_at, updated_at, modified_at, phase) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
					).run(id, CURRENT_CHAT_VERSION + 1, "Future Chat", "teach", now, now, now, "probe");
					db.prepare("INSERT INTO chat_messages (chat_id, messages_json) VALUES (?, ?)").run(id, "[]");
				},
			};
		},
	},
];

after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	for (const dir of tempDirs) {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

for (const backend of backends) {
	describe(`M0-02 ChatStore parity (${backend.name})`, () => {
		it("creates teach and practice chats with defaults, stamps CURRENT_CHAT_VERSION, and emits chats-changed", () => {
			const { chatStore } = backend.setup();

			const createEvents = captureEvents(() => {
				const teach = chatStore.createChat("   ", undefined, { subject: "Math", topic: "Matrices" }, true);
				assert.equal(teach.title, "Untitled session");
				assert.equal(teach.kind, undefined);
				assert.equal(teach.autoTitlePending, true);
				assert.equal(teach.version, CURRENT_CHAT_VERSION);
				assert.deepEqual(teach.learningContext, { subject: "Math", topic: "Matrices" });
				assert.deepEqual(teach.messages, []);

				const practice = chatStore.createChat(" Derivatives ", "practice");
				assert.equal(practice.title, "Derivatives");
				assert.equal(practice.kind, "practice");
				assert.equal(practice.autoTitlePending, undefined);
				assert.equal(practice.version, CURRENT_CHAT_VERSION);
			});

			assert.equal(createEvents.filter((e) => e.type === "chats-changed").length, 2);

			const summaries = chatStore.listChats();
			assert.equal(summaries.length, 2);
			const teachSummary = summaries.find((s) => s.title === "Untitled session");
			const practiceSummary = summaries.find((s) => s.title === "Derivatives");
			assert.ok(teachSummary);
			assert.ok(practiceSummary);
			assert.equal(teachSummary.kind, "teach");
			assert.equal(teachSummary.phase, "probe");
			assert.equal(teachSummary.messageCount, 0);
			assert.equal(teachSummary.pendingQuestion, false);
			assert.equal(teachSummary.pendingProblem, false);
			assert.deepEqual(teachSummary.learningContext, { subject: "Math", topic: "Matrices" });
			assert.equal(practiceSummary.kind, "practice");
		});

		it("enforces SILENCE LAW and updatedAt timestamp semantics across all chat mutations", () => {
			const { chatStore } = backend.setup();
			const created = chatStore.createChat("Algebra", undefined, undefined, true);
			const initialUpdatedAt = created.updatedAt;

			sleepSync(15);

			// All non-message mutations must NOT advance updatedAt and must be SILENT (except renameChat)
			const silentEvents = captureEvents(() => {
				chatStore.saveSettings(created.id, { thinkingLevel: "medium" });
				chatStore.saveLearningContext?.(created.id, { subject: "Math", topic: "Groups", goalId: "goal_1" });
				const tree: PlanTree = { nodes: [{ id: "n1", title: "Basics" }], edges: [], version: 1 };
				chatStore.saveTree(created.id, tree);

				const turnUsage: TurnUsage = {
					id: "turn_1",
					messageId: "m1",
					at: new Date().toISOString(),
					model: "openai:gpt-5",
					steps: [],
				};
				chatStore.appendTurnUsage(created.id, turnUsage);
				chatStore.appendTurnUsage(created.id, turnUsage); // idempotent by id

				const extUsage: ExtractionRunUsage = {
					startedAt: 1700000000000,
					at: new Date().toISOString(),
					durationMs: 120,
					stages: {
						extractor: { model: "openai:gpt-5-mini", steps: [] },
						auditor: { model: "openai:gpt-5-mini", steps: [] },
					},
				};
				chatStore.appendExtractionUsage(created.id, extUsage);
				chatStore.appendExtractionUsage(created.id, extUsage); // idempotent by startedAt

				const pngBytes = Buffer.from("fake-png-payload");
				const sha = createHash("sha256").update(pngBytes).digest("hex");
				chatStore.saveImageSnapshot(created.id, sha, {
					mimeType: "image/png",
					data: pngBytes.toString("base64"),
					width: 100,
					height: 80,
				});
				chatStore.saveImageSnapshot(created.id, sha, {
					mimeType: "image/png",
					data: pngBytes.toString("base64"),
					width: 100,
					height: 80,
				}); // idempotent by snapshotId

				const thread: SideChatThread = {
					id: "sc_1",
					anchor: { messageId: "m1", partId: "m1-t0", blockIndex: 0, blockText: "x" },
					open: true,
					createdAt: new Date().toISOString(),
					messages: [],
				};
				const afterAdd = chatStore.updateSideChats(created.id, (prev) => [...prev, thread]);
				assert.equal(afterAdd?.length, 1);
				const afterClear = chatStore.updateSideChats(created.id, () => []);
				assert.deepEqual(afterClear, []);
			});

			assert.equal(silentEvents.length, 0, "content mutations must obey SILENCE LAW");

			const afterSilent = chatStore.getChat(created.id) as ChatRecord;
			assert.equal(afterSilent.updatedAt, initialUpdatedAt, "non-message writes must not bump updatedAt");
			assert.equal(afterSilent.turns?.length, 1, "appendTurnUsage must deduplicate by id");
			assert.equal(afterSilent.extractions?.length, 1, "appendExtractionUsage must deduplicate by startedAt");
			assert.equal(Object.keys(afterSilent.imageSnapshots ?? {}).length, 1);
			assert.equal(afterSilent.sideChats, undefined, "empty sideChats should be omitted");
			assert.deepEqual(afterSilent.settings, { thinkingLevel: "medium" });
			assert.deepEqual(afterSilent.learningContext, { subject: "Math", topic: "Groups", goalId: "goal_1" });
			assert.deepEqual(afterSilent.tree, { nodes: [{ id: "n1", title: "Basics" }], edges: [], version: 1 });

			// renameChat emits chats-changed, clears autoTitlePending, falls back on blank, does NOT bump updatedAt
			const renameEvents = captureEvents(() => {
				const renamed = chatStore.renameChat(created.id, "  Linear Algebra  ");
				assert.equal(renamed.title, "Linear Algebra");
				assert.equal(renamed.autoTitlePending, undefined);
				assert.equal(renamed.updatedAt, initialUpdatedAt);

				const blankRenamed = chatStore.renameChat(created.id, "   ");
				assert.equal(blankRenamed.title, "Untitled session");
			});
			assert.equal(renameEvents.filter((e) => e.type === "chats-changed").length, 2);

			// saveMessages IS silent AND DOES bump updatedAt + updates derived summary fields
			sleepSync(15);
			const msgs = makeProbeDoneAndDanglingQuizMessages();
			const saveMsgEvents = captureEvents(() => {
				chatStore.saveMessages(created.id, msgs);
			});
			assert.equal(saveMsgEvents.length, 0, "saveMessages must be silent");

			const afterMessages = chatStore.getChat(created.id) as ChatRecord;
			assert.ok(afterMessages.updatedAt > initialUpdatedAt, "saveMessages must advance updatedAt");
			assert.equal(afterMessages.messages.length, 3);

			const summary = chatStore.listChats().find((s) => s.id === created.id);
			assert.ok(summary);
			assert.equal(summary.messageCount, 3);
			assert.equal(summary.phase, "teach");
			assert.equal(summary.pendingQuestion, true);
			assert.equal(summary.pendingProblem, false);
		});

		it("tracks pendingProblem on practice chats and sorts listChats newest updatedAt first", () => {
			const { chatStore } = backend.setup();
			const first = chatStore.createChat("Older", "practice");
			sleepSync(15);
			const second = chatStore.createChat("Newer");
			assert.deepEqual(
				chatStore.listChats().map((c) => c.id),
				[second.id, first.id],
			);

			sleepSync(15);
			chatStore.saveMessages(first.id, makeActiveProblemMessages());
			const ordered = chatStore.listChats();
			assert.deepEqual(
				ordered.map((c) => c.id),
				[first.id, second.id],
			);
			assert.equal(ordered[0]!.pendingProblem, true);
			assert.equal(ordered[1]!.pendingProblem, false);
		});

		it("matches error, deletion, image SHA-256, and future-version refusal contracts", () => {
			const { chatStore, seedFutureVersionChat } = backend.setup();

			// Unknown chat behaviors
			assert.equal(chatStore.getChat("missing_chat"), null);
			assert.equal(chatStore.updateSideChats("missing_chat", (t) => t), null);
			assert.equal(chatStore.deleteChat("missing_chat"), false);

			assert.throws(() => chatStore.saveMessages("missing_chat", []), /Chat not found/i);
			assert.throws(() => chatStore.saveTree("missing_chat", { nodes: [], edges: [], version: 1 }), /Chat not found/i);
			assert.throws(() => chatStore.saveSettings("missing_chat", {}), /Chat not found/i);
			assert.throws(() => chatStore.saveLearningContext?.("missing_chat", {}), /Chat not found/i);
			assert.throws(() => chatStore.renameChat("missing_chat", "New"), /Chat not found/i);
			assert.throws(
				() => chatStore.appendTurnUsage("missing_chat", { id: "t", messageId: "m", at: "", model: "x", steps: [] }),
				/Chat not found/i,
			);
			assert.throws(
				() =>
					chatStore.appendExtractionUsage("missing_chat", {
						startedAt: 1,
						at: "",
						durationMs: 1,
						stages: { extractor: { model: "x", steps: [] }, auditor: { model: "x", steps: [] } },
					}),
				/Chat not found/i,
			);

			// Invalid id rejected identically to missing chat (never escapes directory)
			assert.equal(chatStore.getChat("../escape"), null);
			assert.throws(() => chatStore.saveMessages("../escape", []), /Chat not found/i);

			// Image snapshot SHA-256 mismatch rejected
			const chat = chatStore.createChat("Images");
			assert.throws(
				() =>
					chatStore.saveImageSnapshot(chat.id, "0".repeat(64), {
						mimeType: "image/png",
						data: Buffer.from("mismatch").toString("base64"),
						width: 10,
						height: 10,
					}),
				/Invalid image snapshot identity/i,
			);
			assert.throws(
				() =>
					chatStore.saveImageSnapshot(chat.id, "not-a-sha", {
						mimeType: "image/png",
						data: Buffer.from("mismatch").toString("base64"),
						width: 10,
						height: 10,
					}),
				/Invalid image snapshot identity/i,
			);

			// Future schema version refusal
			seedFutureVersionChat("chat_future_1");
			assert.equal(chatStore.getChat("chat_future_1"), null);
			assert.equal(chatStore.listChats().some((s) => s.id === "chat_future_1"), false);

			// Delete emits chats-changed ONLY on actual removal
			const delExisting = captureEvents(() => {
				assert.equal(chatStore.deleteChat(chat.id), true);
			});
			assert.equal(delExisting.filter((e) => e.type === "chats-changed").length, 1);

			const delAgain = captureEvents(() => {
				assert.equal(chatStore.deleteChat(chat.id), false);
			});
			assert.equal(delAgain.length, 0);
		});
	});

	describe(`M0-02 JobStore parity (${backend.name})`, () => {
		it("creates, reads, updates (with explicit/auto updatedAt), lists, finds, and deletes jobs with exact events", () => {
			const { jobStore } = backend.setup();

			let job1Id = "";
			let job2Id = "";
			const createEvents = captureEvents(() => {
				const j1 = jobStore.createJob({
					kind: "pdf",
					chatId: "chat_a",
					toolCallId: "tc_1",
					input: { file: "a.pdf" },
					activity: "reading page 1",
				});
				job1Id = j1.id;
				assert.equal(j1.status, "running");
				assert.equal(j1.activity, "reading page 1");
				assert.deepEqual(j1.input, { file: "a.pdf" });

				const j2 = jobStore.createJob({
					kind: "plugin",
					chatId: "chat_a",
					toolCallId: "tc_2",
					plugin: { pluginId: "p1", toolName: "t1", workerId: "w1", requestId: "r1" },
				});
				job2Id = j2.id;
				assert.equal(j2.activity, "starting");
				assert.equal(j2.plugin?.pluginId, "p1");

				jobStore.createJob({
					kind: "research",
					chatId: "chat_b",
					toolCallId: "tc_3",
				});
			});
			assert.equal(createEvents.filter((e) => e.type === "jobs-changed").length, 3);

			// Explicit updatedAt ordering honored
			const updateEvents = captureEvents(() => {
				const u1 = jobStore.updateJob(job1Id, {
					status: "done",
					activity: "finished",
					result: { ok: true },
					updatedAt: "2026-12-03T12:00:00.000Z",
				});
				assert.equal(u1?.status, "done");
				assert.equal(u1?.updatedAt, "2026-12-03T12:00:00.000Z");
				assert.deepEqual(u1?.result, { ok: true });

				const u2 = jobStore.updateJob(job2Id, {
					activity: "working",
					updatedAt: "2026-12-03T13:00:00.000Z",
				});
				assert.equal(u2?.updatedAt, "2026-12-03T13:00:00.000Z");

				// Missing job returns null and emits NOTHING
				assert.equal(jobStore.updateJob("missing_job", { status: "error" }), null);
			});
			assert.equal(updateEvents.filter((e) => e.type === "jobs-changed").length, 2);
			assert.equal(jobStore.getJob("missing_job"), null);
			assert.equal(jobStore.getJob("../bad"), null);

			// Auto-bump updatedAt when patch.updatedAt is omitted
			sleepSync(15);
			const autoUpdated = jobStore.updateJob(job1Id, { activity: "re-checked" });
			assert.ok(autoUpdated && autoUpdated.updatedAt !== "2026-12-03T12:00:00.000Z");

			// listJobs filters by chatId and sorts newest updatedAt first
			const chatAJobs = jobStore.listJobs("chat_a");
			assert.equal(chatAJobs.length, 2);
			assert.ok(chatAJobs[0]!.updatedAt >= chatAJobs[1]!.updatedAt);
			assert.equal(jobStore.findJobByToolCallId("chat_a", "tc_2")?.id, job2Id);
			assert.equal(jobStore.findJobByToolCallId("chat_a", "tc_3"), null);

			// deleteJobsForChat removes only target chat's jobs and emits once only if >0 removed
			const delEvents = captureEvents(() => {
				assert.equal(jobStore.deleteJobsForChat("chat_a"), 2);
				assert.equal(jobStore.deleteJobsForChat("chat_a"), 0);
			});
			assert.equal(delEvents.filter((e) => e.type === "jobs-changed").length, 1);
			assert.equal(jobStore.listJobs("chat_a").length, 0);
			assert.equal(jobStore.listJobs("chat_b").length, 1);
		});
	});
}

describe("M0-02 SQLite-specific isolation & lazy-payload guarantees", () => {
	it("listChats() loads NEITHER chat_messages NOR chat_image_snapshots", () => {
		const dir = makeTempDir();
		const store = createSqliteChatStore(dir);
		const db = getAppDb(dir);

		const chat = store.createChat("Physics", undefined, { subject: "Physics", topic: "Optics" });
		store.saveMessages(chat.id, makeProbeDoneAndDanglingQuizMessages());
		const pngBytes = Buffer.from("large-image-payload-bytes");
		const sha = createHash("sha256").update(pngBytes).digest("hex");
		store.saveImageSnapshot(chat.id, sha, {
			mimeType: "image/png",
			data: pngBytes.toString("base64"),
			width: 1920,
			height: 1080,
		});

		// Corrupt both heavy tables directly in SQLite; if listChats() touched or parsed either, it would throw or fail!
		db.prepare("UPDATE chat_messages SET messages_json = '<<<CORRUPT-NOT-JSON>>>' WHERE chat_id = ?").run(chat.id);
		db.prepare("UPDATE chat_image_snapshots SET data = '<<<CORRUPT-IMAGE>>>' WHERE chat_id = ?").run(chat.id);

		const summaries = store.listChats();
		assert.equal(summaries.length, 1);
		const s = summaries[0]!;
		assert.equal(s.id, chat.id);
		assert.equal(s.messageCount, 3);
		assert.equal(s.phase, "teach");
		assert.equal(s.pendingQuestion, true);
		assert.equal(s.pendingProblem, false);
		assert.equal("messages" in s, false);
		assert.equal("imageSnapshots" in s, false);
		assert.equal("turns" in s, false);
		assert.equal("extractions" in s, false);
		assert.equal("sideChats" in s, false);
		assert.equal("tree" in s, false);

		// Confirm deleteChat cascades both heavy tables cleanly
		assert.equal(store.deleteChat(chat.id), true);
		assert.equal(db.prepare("SELECT COUNT(*) AS c FROM chat_messages WHERE chat_id = ?").get(chat.id)?.c, 0);
		assert.equal(db.prepare("SELECT COUNT(*) AS c FROM chat_image_snapshots WHERE chat_id = ?").get(chat.id)?.c, 0);
	});
});
