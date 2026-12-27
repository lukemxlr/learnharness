/**
 * Regression test for GitHub issue #461:
 * Prober must stop immediately after a clean `probe_done` (never running an
 * extra closing turn that repeats the summary via `send_to_user` or prose),
 * while still continuing to recover on refused (`details.ok === false`) or
 * errored (`isError: true`) `probe_done` results.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
	createFauxCore,
	fauxAssistantMessage,
	fauxText,
	fauxToolCall,
	type FauxResponseStep,
} from "@earendil-works/pi-ai";
import type { PiEngine } from "../src/agent/models.ts";
import type { SteerMessage } from "../src/core/contracts.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import type { TurnInput } from "../src/core/input-events.ts";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-probe-done-stop-"));
const originalEnv = process.env;
const originalFetch = globalThis.fetch;
process.env = {
	...(originalEnv.NODE_TEST_CONTEXT ? { NODE_TEST_CONTEXT: originalEnv.NODE_TEST_CONTEXT } : {}),
	...(originalEnv.NODE_OPTIONS ? { NODE_OPTIONS: originalEnv.NODE_OPTIONS } : {}),
	NODE_ENV: "test",
	LH_DATA_DIR: path.join(scratch, "data"),
	LH_AUTH_FILE: path.join(scratch, "auth.json"),
	HOME: path.join(scratch, "home"),
	OPENROUTER_API_KEY: "test-key-presence-gate",
};
fs.writeFileSync(process.env.LH_AUTH_FILE!, "{}");
globalThis.fetch = async () => {
	throw new Error("CLOSED: unexpected network request");
};
const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { closeAllAppDbs } = await import("../src/store/sqlite/db.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
const boot = bootstrapProfileStorage(process.env.LH_DATA_DIR!);
assert.equal(boot.ok, true, "test profile bootstrap must succeed");

after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	process.env = originalEnv;
	globalThis.fetch = originalFetch;
	fs.rmSync(scratch, { recursive: true, force: true });
});

const { createPracticeAgent, createProberAgent, createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
const { probeDoneTool } = await import("../src/agent/tools/probe.ts");
const { SEND_TO_USER_TOOL, hasProbeDone, hasUnresolvedQuestion, endsInDismissal, newAnswerResult } = await import("../src/core/native-messages.ts");
const { HANDOFF_TEXT } = await import("../src/core/contracts.ts");
const { dismissAppends } = await import("../src/core/input-events.ts");
const { dismissedAnswer } = await import("../src/core/question-core.ts");
const { phaseAt3Lh } = await import("../src/core/phases.ts");
const { stores } = await import("../src/server/stores.ts");
const { chatStore, jobStore } = stores;
const { handleChatInput, handleChatRequest } = await import("../src/server/chat-handler.ts");
const { projectView } = await import("../src/core/view.ts");
const { SessionModel } = await import("../components/session-core.ts");
const { newCompactionMarker } = await import("../src/core/compaction.ts");
const { activityFeed } = await import("../src/server/observability.ts");
const { buildProbeHandoffSteer, buildSubagentSteer } = await import("../src/core/contracts.ts");
const { deliverJobResult, discardChatDeliveries, listJobs, recoverStaleJobs, setJobRespawn, setTurnRunner } = await import("../src/server/jobs.ts");
const { runningTurn } = await import("../src/server/turn-runs.ts");
const { isTurnRunning } = await import("../src/server/turn-liveness.ts");

const ASSESSMENT = {
	strands: [
		{
			strand: "derivative as a limit",
			assessment: "Floor: slope of tangent intuition. Ceiling: epsilon-delta limits untested.",
		},
	],
	summary: "Start from secant-to-tangent limits.",
};

function scripted(provider: string, id: string, steps: FauxResponseStep[]) {
	const faux = createFauxCore({ provider, models: [{ id }] });
	faux.setResponses(steps);
	const engine: PiEngine = { model: faux.getModel(), streamFn: faux.streamSimple };
	return { engine, faux };
}

const PROBE_QUESTION = {
	question: "What happens to the secant slope as h approaches 0?",
	options: [
		{ label: "Approaches tangent slope", value: "a" },
		{ label: "Always zero", value: "b" },
	],
	correctAnswer: "a",
	explanation: "The limit of the difference quotient is the tangent slope.",
};

function openProbeQuestionMessage(): LhMessage {
	return {
		...fauxAssistantMessage([
			fauxToolCall(
				"probe",
				PROBE_QUESTION,
				{ id: "open-probe-q" },
			),
		], { stopReason: "toolUse" }),
		id: "m-open-q",
	} as LhMessage;
}

function concludedProbePair(): [LhMessage, Extract<LhMessage, { role: "toolResult" }>] {
	const call = {
		...fauxAssistantMessage([fauxToolCall("probe_done", { assessment: ASSESSMENT }, { id: "pd" })], { stopReason: "toolUse" }),
		id: "pd-call",
	} as LhMessage;
	const result: Extract<LhMessage, { role: "toolResult" }> = {
		role: "toolResult", id: "pd-result", toolCallId: "pd", toolName: "probe_done",
		content: [{ type: "text", text: "Concluded." }], isError: false, details: { ok: true }, timestamp: Date.now(),
	};
	return [call, result];
}

describe("issue #461: prober stops cleanly after probe_done", () => {
	for (const [provider, modelId, hasSendToUser] of [
		["anthropic", "claude-opus-5-5", true],
		["openrouter", "z-ai/glm-5.3-flash", false],
	] as const) {
		it(`${provider}/${modelId}: clean probe_done ends the prober turn in 1 model call`, async () => {
			const chatId = chatStore.createChat(`Clean probe_done (${provider})`).id;
			const delivered: SteerMessage[] = [];
			const { engine, faux } = scripted(provider, modelId, [
				fauxAssistantMessage(
					[fauxToolCall("probe_done", { assessment: ASSESSMENT }, { id: "pd-clean" })],
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage(
					hasSendToUser
						? [
								fauxToolCall(SEND_TO_USER_TOOL, { message: "Duplicate closing summary." }, { id: "dup-send" }),
								fauxText("Trailing duplicate summary prose."),
							]
						: [fauxText("Trailing duplicate summary prose.")],
				),
			]);

			const agent = createProberAgent({ chatId, chatStore, jobStore, deliver: (s) => delivered.push(s), spawn: () => {} }, { engine });
			assert.equal(
				agent.state.tools.some((t) => t.name === SEND_TO_USER_TOOL),
				hasSendToUser,
			);

			await agent.prompt("Here is my answer.");

			assert.equal(faux.state.callCount, 1, "prober must stop after 1 model call on clean probe_done");
			assert.equal(delivered.length, 1, "handoff steer queued once");
			const pdResult = agent.state.messages.find((m) => m.role === "toolResult" && m.toolCallId === "pd-clean");
			assert.ok(pdResult && pdResult.role === "toolResult");
			assert.equal(pdResult.isError, false);
			assert.deepEqual(pdResult.details, { ok: true });
		});

		it(`${provider}/${modelId}: mixed batch (${hasSendToUser ? "send_to_user" : "text"} + clean probe_done) stops in 1 model call`, async () => {
			const chatId = chatStore.createChat(`Mixed probe_done (${provider})`).id;
			const delivered: SteerMessage[] = [];
			const turnOneContent = hasSendToUser
				? [
						fauxToolCall(SEND_TO_USER_TOOL, { message: "Got it — handing off to your lesson plan." }, { id: "send-1" }),
						fauxToolCall("probe_done", { assessment: ASSESSMENT }, { id: "pd-mixed" }),
					]
				: [
						fauxText("Got it — handing off to your lesson plan."),
						fauxToolCall("probe_done", { assessment: ASSESSMENT }, { id: "pd-mixed" }),
					];

			const { engine, faux } = scripted(provider, modelId, [
				fauxAssistantMessage(turnOneContent, { stopReason: "toolUse" }),
				fauxAssistantMessage(
					hasSendToUser
						? [
								fauxToolCall(SEND_TO_USER_TOOL, { message: "Extra repeated summary." }, { id: "dup-send-2" }),
								fauxText("Extra trailing prose."),
							]
						: [fauxText("Extra trailing prose.")],
				),
			]);

			const agent = createProberAgent({ chatId, chatStore, jobStore, deliver: (s) => delivered.push(s), spawn: () => {} }, { engine });
			await agent.prompt("Ready to move on.");

			assert.equal(faux.state.callCount, 1, "mixed batch with clean probe_done must end in 1 model call");
			assert.equal(delivered.length, 1);
			const results = agent.state.messages.filter((m) => m.role === "toolResult");
			assert.equal(results.length, hasSendToUser ? 2 : 1);
			assert.ok(results.every((r) => r.role === "toolResult" && !r.isError));
		});

		it(`${provider}/${modelId}: refused probe_done (details.ok === false, isError: false) does NOT stop the turn`, async () => {
			const chatId = chatStore.createChat(`Refused probe_done (${provider})`).id;
			chatStore.saveMessages(chatId, [openProbeQuestionMessage()]);
			const delivered: SteerMessage[] = [];

			const { engine, faux } = scripted(provider, modelId, [
				fauxAssistantMessage(
					[fauxToolCall("probe_done", { assessment: ASSESSMENT }, { id: "pd-refused" })],
					{ stopReason: "toolUse" },
				),
				(context) => {
					const refused = context.messages.find((m) => m.role === "toolResult" && m.toolCallId === "pd-refused");
					assert.ok(refused && refused.role === "toolResult");
					assert.equal(refused.isError, false);
					assert.equal((refused.details as { ok?: unknown })?.ok, false);
					return fauxAssistantMessage([fauxText("Please answer the open question above first.")]);
				},
			]);

			const agent = createProberAgent({ chatId, chatStore, jobStore, deliver: (s) => delivered.push(s), spawn: () => {} }, { engine });
			await agent.prompt("Wait, skip ahead.");

			assert.equal(faux.state.callCount, 2, "prober must continue to 2nd turn to recover after refused probe_done");
			assert.equal(delivered.length, 0, "handoff must not queue on refusal");
		});

		it(`${provider}/${modelId}: mixed clean question + refused probe_done still stops the turn`, async () => {
			const chatId = chatStore.createChat(`Mixed question + refused probe_done (${provider})`).id;
			chatStore.saveMessages(chatId, [openProbeQuestionMessage()]);
			const delivered: SteerMessage[] = [];

			const { engine, faux } = scripted(provider, modelId, [
				fauxAssistantMessage(
					[
						fauxToolCall(
							"probe",
							{
								question: "What happens as h approaches 0?",
								options: [
									{ label: "Secant approaches tangent", value: "a" },
									{ label: "Zero", value: "b" },
								],
								correctAnswer: "a",
								explanation: "The secant slope converges to the tangent slope.",
							},
							{ id: "q-clean-mixed" },
						),
						fauxToolCall("probe_done", { assessment: ASSESSMENT }, { id: "pd-refused-mixed" }),
					],
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage([fauxText("Must not run a 2nd turn while a clean question is open.")]),
			]);

			const agent = createProberAgent({ chatId, chatStore, jobStore, deliver: (s) => delivered.push(s), spawn: () => {} }, { engine });
			await agent.prompt("Wait.");

			assert.equal(faux.state.callCount, 1, "clean question must still stop turn even when probe_done was refused");
			assert.equal(delivered.length, 0, "refused probe_done must not queue handoff");
			const pdResult = agent.state.messages.find((m) => m.role === "toolResult" && m.toolCallId === "pd-refused-mixed");
			assert.ok(pdResult && pdResult.role === "toolResult");
			assert.equal((pdResult.details as { ok?: unknown })?.ok, false);
		});

		it(`${provider}/${modelId}: errored probe_done (isError: true) does NOT stop the turn`, async () => {
			const chatId = chatStore.createChat(`Errored probe_done (${provider})`).id;
			const delivered: SteerMessage[] = [];

			const { engine, faux } = scripted(provider, modelId, [
				// Empty strands violates minItems: 1 in probeDoneInputSchema -> pi returns isError: true
				fauxAssistantMessage(
					[fauxToolCall("probe_done", { assessment: { strands: [] } }, { id: "pd-err" })],
					{ stopReason: "toolUse" },
				),
				(context) => {
					const errored = context.messages.find((m) => m.role === "toolResult" && m.toolCallId === "pd-err");
					assert.ok(errored && errored.role === "toolResult");
					assert.equal(errored.isError, true);
					return fauxAssistantMessage(
						[fauxToolCall("probe_done", { assessment: ASSESSMENT }, { id: "pd-retry-ok" })],
						{ stopReason: "toolUse" },
					);
				},
				fauxAssistantMessage([fauxText("Must not run a 3rd turn after recovery probe_done succeeds.")]),
			]);

			const agent = createProberAgent({ chatId, chatStore, jobStore, deliver: (s) => delivered.push(s), spawn: () => {} }, { engine });
			await agent.prompt("Assess me.");

			assert.equal(faux.state.callCount, 2, "errored probe_done continues to turn 2, then clean retry stops at turn 2");
			assert.equal(delivered.length, 1);
		});
	}

	for (const mode of ["live", "offline", "question", "restart", "mixed-restart", "job-recovery", "late-job"] as const) {
		const withQuestion = mode === "question";
		const hasJob = mode === "job-recovery" || mode === "late-job";
		const restarted = mode === "restart" || mode === "mixed-restart" || hasJob;
		const mixedBatch = !restarted || mode === "mixed-restart";
		const title = {
			live: "wakes the teacher's planning turn",
			offline: "wakes the teacher even without a mounted client",
			question: "holds the handoff behind question and dismissal gates",
			restart: "recovers the handoff on mount after losing the queue",
			"mixed-restart": "recovers the handoff after losing a mixed batch's queue",
			"job-recovery": "recovers the handoff before a pending job in the same wake",
			"late-job": "recovers the handoff before a newly finished job in the same wake",
		}[mode];
		it(`a successful conclusion ${title}`, { timeout: 15_000 }, async () => {
			const chatId = chatStore.createChat("Probe handoff integration").id;
			chatStore.saveSettings(chatId, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
			const prober = scripted("openrouter", "z-ai/glm-5.3-flash", [
				fauxAssistantMessage([
					fauxToolCall("probe_done", { assessment: ASSESSMENT }, { id: "pd-ok" }),
					...(mixedBatch ? [fauxToolCall("probe_done", { assessment: { strands: [] } }, { id: "pd-invalid" })] : []),
					...(withQuestion ? [fauxToolCall("probe", PROBE_QUESTION, { id: "late-probe-q" })] : []),
				], { stopReason: "toolUse" }),
				fauxAssistantMessage("Unwanted second prober call."),
			]);
			const planningContexts: boolean[] = [];
			const jobContexts: boolean[] = [];
			const brief = "A recovered background research brief.";
			const teacher = scripted("openrouter", "z-ai/glm-5.3-flash", [
				...(withQuestion ? [fauxAssistantMessage("Understood, moving on.")] : []),
				...Array.from({ length: 2 }, (_, index): FauxResponseStep[] => [
					(context) => {
						planningContexts.push(context.messages.some((message) => message.role === "user" && JSON.stringify(message.content).includes(HANDOFF_TEXT)));
						jobContexts.push(context.messages.some(message => message.role === "user" && JSON.stringify(message.content).includes(brief)));
						return fauxAssistantMessage([
							fauxToolCall("plan_init", { mermaid: "graph TD\n  secant[Secant slopes] --> tangent[Tangent slopes]\n" }, { id: index === 0 ? "plan" : "duplicate-plan" }),
						], { stopReason: "toolUse" });
					},
					fauxAssistantMessage("Here is the plan."),
				]).flat(),
			]);
			const queued: SteerMessage[] = [];
			const selections: boolean[] = [];
			let delivered = false;
			let wakes = 0;
			let wakeFinished = false;
			let wakeStatus: number | undefined;
			const attemptedChats: string[] = [];
			const factory: NonNullable<Parameters<typeof handleChatInput>[2]> = (opts) => {
				selections.push(opts.teaching);
				const ctx = { chatId, chatStore, jobStore, spawn: () => assert.fail("unexpected background job") };
				return opts.teaching
					? createTeacherAgent(ctx, { ...opts, engine: teacher.engine })
					: createProberAgent({ ...ctx, deliver: (steer) => {
						queued.push(steer);
						// The restart case models loss of just the in-memory queue,
						// preserving the exact persisted prober result.
						if (!restarted) void deliverJobResult(steer).then(() => { delivered = true; });
					} }, { ...opts, engine: prober.engine });
			};
			async function turn(input: TurnInput) {
				const ack = await handleChatInput(chatId, input, factory);
				const handle = runningTurn(chatId);
				if (handle) await new Response(handle.subscribe()).text();
				return ack.status;
			}
			// Only replace the model/runner seam. Real chat admission, tool execution,
			// persistence, settlement, handoff queue, wake gates and planning tool.
			setTurnRunner(async (cid, input) => {
				attemptedChats.push(cid);
				assert.equal(cid, chatId);
				assert.equal(input.type, "steers");
				if (!restarted) assert.deepEqual(input.steers, queued);
				// Reconstructed markers keep all fields except construction time.
				assert.deepEqual(input.steers.map((steer, i) => ({ ...steer, timestamp: queued[i]?.timestamp })), queued);
				assert.equal(isTurnRunning(chatId), false, "prober has settled before the wake");
				wakes++;
				wakeStatus = await turn(input);
				wakeFinished = true;
				return wakeStatus;
			});
			try {
				assert.equal(await turn({ type: "text", text: "Teach me calculus." }), 200);
				const concluded = chatStore.getChat(chatId)!;
				assert.equal(prober.faux.state.callCount, 1, "no closing call even with an errored sibling probe_done");
				assert.deepEqual(selections, [false]);
				assert.ok(hasProbeDone(concluded.messages));
				assert.equal(phaseAt3Lh(concluded.messages), "plan");
				if (mixedBatch) assert.ok(concluded.messages.some((m) => m.role === "toolResult" && m.toolCallId === "pd-invalid" && m.isError));
				if (mode === "mixed-restart") {
					const last = concluded.messages.at(-1);
					assert.ok(last?.role === "toolResult" && last.toolCallId === "pd-invalid", "the clean probe result is not the last sibling");
				}
				assert.equal(queued.length, 1);
				assert.equal(queued[0]!.customType, "probe-handoff");
				assert.equal(delivered, false);
				assert.ok(!concluded.messages.some((m) => m.id === queued[0]!.id), "the handoff did not ride the prober's live run");

				if (withQuestion) {
					assert.ok(hasUnresolvedQuestion(concluded.messages));
					const answer = newAnswerResult("late-probe-q", "probe", {
						kind: "quiz", questionText: PROBE_QUESTION.question, dontKnow: true, answers: [], answeredAt: new Date().toISOString(),
					});
					assert.equal(SessionModel.needsContinuation([...concluded.messages, answer]), true, "a later real sibling answer still owes a reaction");
					await delay(1600); // longer than the idle grace + poll interval
					assert.equal(wakes, 0, "an unanswered question holds the wake");
					assert.equal(delivered, false);
					// The canonical dismissal append resolves the question silently,
					// but the dismissal pause must keep the same marker queued.
					const dismissed = [...concluded.messages, ...dismissAppends(concluded, {
						type: "dismiss", toolCallId: "late-probe-q", answer: dismissedAnswer("quiz", PROBE_QUESTION.question),
					})];
					chatStore.saveMessages(chatId, dismissed);
					assert.ok(!hasUnresolvedQuestion(dismissed));
					assert.ok(endsInDismissal(dismissed));
					await delay(1600);
					assert.equal(wakes, 0, "a dismissal holds the wake even without an open question");
					assert.equal(delivered, false);
					assert.equal(await turn({ type: "text", text: "Let's move on." }), 200);
				} else if (mode !== "offline") {
					if (mode === "mixed-restart") {
						concluded.messages.push(newCompactionMarker("Prior knowledge", { firstKeptMessageId: concluded.messages.at(-1)!.id, tokensBefore: 1000, at: "fixture" }));
						chatStore.saveMessages(chatId, concluded.messages);
					}
					assert.equal(SessionModel.needsContinuation(concluded.messages), false, "sync must not compete with the server wake");
					assert.equal(await turn({ type: "continue" }), 409, "stale clients cannot start a second planning turn");
					if (restarted) assert.equal(wakes, 0, "no queue survived the restart");
					if (hasJob) {
						// A restored or newly finished job shares the wake.
						// The planning handoff must come first.
						const result = { brief, sources: [] };
						const pendingJob = (cid: string) => {
							const job = jobStore.createJob({ kind: "research", chatId: cid, toolCallId: "fixture-research" });
							return jobStore.updateJob(job.id, { status: "done", result, delivery: { kind: "result", status: "pending" } })!;
						};
						queued.push(buildSubagentSteer(pendingJob(chatId), result));
						if (mode === "late-job") void deliverJobResult(queued[1]!);
					}
					if (mode !== "late-job") {
						// Two mounts share the same server queue, including after a restart.
						const mount = async () => {
							const client = new SessionModel({ chatId, initialMessages: concluded.messages });
							client.send = async (input) => {
								const res = await handleChatRequest(new Request("http://test/api/chat", {
									method: "POST", body: JSON.stringify({ chatId, input }),
								}), factory);
								assert.equal(res.status, 200);
								return true;
							};
							await client.continueIfOwed(concluded.messages, "mount");
						};
						await Promise.all([mount(), mount()]);
					}
				}

				for (let i = 0; i < 200 && !wakeFinished; i++) await delay(25);
				assert.ok(wakeFinished, "the queued handoff must wake a new planning turn");
				assert.equal(wakeStatus, 200);
				assert.equal(wakes, 1);
				if (!restarted) assert.equal(delivered, true);
				assert.deepEqual(selections, withQuestion ? [false, true, true] : [false, true]);
				assert.equal(prober.faux.state.callCount, 1);
				assert.equal(teacher.faux.state.callCount, withQuestion ? 3 : 2);
				const saved = chatStore.getChat(chatId)!;
				assert.equal(saved.messages.filter((m) => m.id === queued[0]!.id).length, 1);
				assert.deepEqual(saved.messages.slice(0, concluded.messages.length), concluded.messages, "the wake only appends to saved history");
				assert.ok(saved.messages.findIndex((m) => m.id === queued[0]!.id) > concluded.messages.length - 1);
				assert.deepEqual(planningContexts, [true], "the only planning request must contain the actual handoff instruction");
				assert.deepEqual(jobContexts, [hasJob]);
				if (hasJob) {
					assert.deepEqual(saved.messages.slice(concluded.messages.length, concluded.messages.length + 2).map(m => m.id), queued.map(m => m.id), "handoff precedes the recovered job result");
				}
				assert.equal(saved.messages.filter(m => m.role === "toolResult" && m.toolName === "plan_init").length, 1);
				assert.equal(saved.messages.filter(m => m.role === "custom" && m.customType === "plan-block").length, 1);
				assert.equal(projectView(saved.messages).flatMap(m => m.parts).filter(p => p.type === "data-probe-handoff").length, 1);
				listJobs(chatId);
				listJobs(chatId);
				await delay(1100);
				assert.equal(wakes, 1, "repeated status reads after delivery must not wake again");
				assert.equal(await turn({ type: "continue", recoverProbeHandoff: true }), 409, "a stale mount cannot replay a delivered handoff");
				assert.deepEqual(attemptedChats, [chatId], "only the chat with a genuine pending wake starts a turn");
				assert.ok(saved.messages.some((m) => m.role === "toolResult" && m.toolCallId === "plan" && !m.isError && (m.details as { ok?: boolean })?.ok));
				assert.deepEqual(saved.tree?.nodes.map((n) => n.id), ["secant", "tangent"]);
				assert.match(JSON.stringify(saved.messages), /Here is the plan/);
			} finally {
				discardChatDeliveries(chatId);
			}
		});
	}

	it("mount recovery does not replay non-terminal, refused, unmatched or already delivered probe conclusions", async () => {
		const [call, result] = concludedProbePair();
		const closing = { ...fauxAssistantMessage("The probe is complete."), id: "old-closing" } as LhMessage;
		const withSibling = {
			...fauxAssistantMessage([
				fauxToolCall("probe_done", { assessment: ASSESSMENT }, { id: "pd" }),
				fauxToolCall("probe", PROBE_QUESTION, { id: "sibling" }),
			], { stopReason: "toolUse" }), id: "pd-and-sibling",
		} as LhMessage;
		const laterAnswer = newAnswerResult("sibling", "probe", {
			kind: "quiz", questionText: PROBE_QUESTION.question, dontKnow: true, answers: [], answeredAt: new Date().toISOString(),
		});
		const cases: Array<{ name: string; messages: (chatId: string) => LhMessage[]; continuation: boolean }> = [
			{ name: "old closing turn", messages: () => [call, result, closing], continuation: false },
			{ name: "already delivered", messages: id => [call, result, buildProbeHandoffSteer(id)], continuation: false },
			{ name: "later learner answer", messages: () => [withSibling, result, laterAnswer], continuation: true },
			{ name: "refused", messages: () => [call, { ...result, details: { ok: false } }], continuation: true },
			{ name: "errored", messages: () => [call, { ...result, isError: true }], continuation: true },
			{ name: "unmatched", messages: () => [call, { ...result, toolCallId: "other" }], continuation: false },
			{ name: "bare call", messages: () => [call], continuation: false },
		];
		let wakes = 0;
		setTurnRunner(async () => { wakes++; return 200; });
		const chats = cases.map(({ name, messages, continuation }) => {
			const { id } = chatStore.createChat(name);
			chatStore.saveSettings(id, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
			const original = messages(id);
			chatStore.saveMessages(id, original);
			assert.equal(SessionModel.needsContinuation(original), continuation, name);
			return { id, original };
		});
		try {
			for (const { id } of chats) {
				const response = await handleChatInput(id, { type: "continue", recoverProbeHandoff: true },
					() => assert.fail("a stale mount cannot dispatch"));
				assert.equal(response.status, 409);
			}
			await delay(1600);
			assert.equal(wakes, 0);
			for (const { id, original } of chats) assert.deepEqual(chatStore.getChat(id)!.messages, original);
		} finally {
			for (const { id } of chats) discardChatDeliveries(id);
		}
	});

	it("a status sweep cannot start planning or restart workers in an unopened probe", async () => {
		const { id } = chatStore.createChat("Unopened probe with pending jobs");
		const messages: LhMessage[] = concludedProbePair();
		const stale = jobStore.createJob({ kind: "research", chatId: id, toolCallId: "stale" });
		const brief = { brief: "Previously delivered", sources: [] };
		jobStore.updateJob(stale.id, { status: "done", result: brief, delivery: { kind: "result", status: "pending" } });
		messages.unshift(buildSubagentSteer(stale, brief));
		chatStore.saveMessages(id, messages);
		const pending = jobStore.createJob({ kind: "research", chatId: id, toolCallId: "pending" });
		jobStore.updateJob(pending.id, { status: "done", result: { brief: "Fixture", sources: [] }, delivery: { kind: "result", status: "pending" } });
		jobStore.createJob({ kind: "research", chatId: id, toolCallId: "orphan" });
		const calls: string[] = [];
		setJobRespawn(jobId => { calls.push(jobId); });
		setTurnRunner(async cid => { calls.push(cid); return 503; });
		try {
			// listJobs disables its production sweep under NODE_ENV=test.
			recoverStaleJobs();
			await delay(1100);
			assert.deepEqual(calls, []);
			assert.equal(jobStore.getJob(pending.id)?.delivery?.status, "pending");
			assert.equal(jobStore.getJob(stale.id)?.delivery?.status, "delivered");
			assert.deepEqual(chatStore.getChat(id)!.messages, messages);
		} finally {
			discardChatDeliveries(id);
			jobStore.deleteJobsForChat(id);
		}
	});

	it("polling and ordinary sync never start planning, including after a failed handoff", async () => {
		const { id } = chatStore.createChat("Unopened probe");
		chatStore.saveSettings(id, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
		const messages = concludedProbePair();
		chatStore.saveMessages(id, messages);
		const client = new SessionModel({ chatId: id, initialMessages: messages });
		let posts = 0;
		client.send = async () => { posts++; return true; };
		let wakes = 0;
		setTurnRunner(async () => { wakes++; return 503; });
		try {
			const poll = async () => {
				activityFeed();
				listJobs(id);
				await client.continueIfOwed(messages);
			};
			await poll();
			await delay(1100);
			assert.equal(posts, 0);
			assert.equal(wakes, 0);
			await assert.rejects(deliverJobResult(buildProbeHandoffSteer(id)), /503/);
			await poll();
			await poll();
			await delay(1100);
			assert.equal(posts, 0);
			assert.equal(wakes, 1);
			assert.deepEqual(chatStore.getChat(id)!.messages, messages);
		} finally {
			discardChatDeliveries(id);
		}
	});

	it("preserves teacher and practice agent stopping behavior unchanged", async () => {
		const quizInput = {
			type: "check",
			nodeId: "synthetic",
			question: "What is 2 + 2?",
			options: [{ label: "4", value: "4" }, { label: "5", value: "5" }],
			correctAnswer: "4",
			explanation: "Two plus two is four.",
		};

		// Teacher: send_to_user alone continues to turn 2
		{
			const { engine, faux } = scripted("anthropic", "claude-opus-5-5", [
				fauxAssistantMessage([fauxToolCall(SEND_TO_USER_TOOL, { message: "Part 1." }, { id: "t-send" })], { stopReason: "toolUse" }),
				fauxAssistantMessage([fauxText("Part 2.")]),
			]);
			const teacher = createTeacherAgent(undefined, { engine });
			await teacher.prompt("Teach me.");
			assert.equal(faux.state.callCount, 2);
		}

		// Teacher: quiz stops in 1 call; invalid quiz retries in turn 2
		{
			const { engine, faux } = scripted("anthropic", "claude-opus-5-5", [
				fauxAssistantMessage(
					[fauxToolCall("quiz", { ...quizInput, correctAnswer: "99" }, { id: "t-bad-q" })],
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage(
					[fauxToolCall("quiz", quizInput, { id: "t-good-q" })],
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage([fauxText("Must not run after clean quiz.")]),
			]);
			const teacher = createTeacherAgent(undefined, { engine });
			await teacher.prompt("Quiz me.");
			assert.equal(faux.state.callCount, 2);
		}

		// Teacher with caller-provided probe_done tool does NOT stop on probe_done (prober-only rule)
		{
			const chatId = chatStore.createChat("Teacher probe_done ignored").id;
			const { engine, faux } = scripted("anthropic", "claude-opus-5-5", [
				fauxAssistantMessage(
					[fauxToolCall("probe_done", { assessment: ASSESSMENT }, { id: "t-pd" })],
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage([fauxText("Continued as expected.")]),
			]);
			const teacher = createTeacherAgent(undefined, {
				engine,
				tools: probeDoneTool({ chatId, chatStore, deliver: () => {} }),
			});
			await teacher.prompt("Continue.");
			assert.equal(faux.state.callCount, 2);
		}

		// Practice: valid problem stops in 1 call; invalid problem retries then stops
		{
			const chatId = chatStore.createChat("Practice stopper unchanged").id;
			const { engine, faux } = scripted("anthropic", "claude-opus-5-5", [
				fauxAssistantMessage(
					[fauxToolCall("problem", { statement: "Incomplete", mode: "recall" }, { id: "p-bad" })],
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage(
					[fauxToolCall("problem", { statement: "Compute 2+2.", mode: "recall", modelSolution: "4" }, { id: "p-good" })],
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage([fauxText("Must not run after clean problem.")]),
			]);
			const practice = createPracticeAgent({ chatId, chatStore }, { engine });
			await practice.prompt("Give me a problem.");
			assert.equal(faux.state.callCount, 2);
		}
	});
});
