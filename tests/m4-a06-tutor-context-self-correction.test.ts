/**
 * M4 / A06 — Prior knowledge & exam scope across compaction, prober fast-track & prompt overrides,
 * loop-breaker error reporting (incl. send_to_user + tool-error streak), collapsed explain card,
 * and DE/EN opening prompt & feedback consistency.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { createAssistantMessageEventStream, type AssistantMessage, type Model } from "@earendil-works/pi-ai";
import type { PiEngine } from "../src/agent/models.ts";
import {
	buildRecommendationsByBudget,
	buildSessionOpeningPrompt,
	buildTutorMemoryBrief,
	detectContentLanguage,
	formatLoopBreakerNotice,
	newUserMessage,
	SEND_TO_USER_TOOL,
	type LhMessage,
} from "../src/core/index.ts";

const isolatedDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-m4-a06-"));
process.env.LH_DATA_DIR = isolatedDataDir;

const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { closeAllAppDbs } = await import("../src/store/sqlite/db.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
const boot = bootstrapProfileStorage(isolatedDataDir);
assert.equal(boot.ok, true, boot.ok ? "" : `bootstrap failed (${boot.code}): ${boot.error}`);

after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	fs.rmSync(isolatedDataDir, { recursive: true, force: true });
});

function fakeModel(id = "mock-m4-a06"): Model<any> {
	return {
		id,
		name: id,
		api: "openai-responses",
		provider: "mock",
		baseUrl: "http://mock.invalid",
		reasoning: false,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 128_000,
		maxTokens: 4096,
	};
}

describe("M4 / A06 — Tutor context, prior knowledge, loop breaker & DE/EN consistency", () => {
	it("includes exam date, excluded topics, permitted aids, plan section, and prior-knowledge signal with and without prior evidence (and survives compaction)", async t => {
		// Keep the fixture between the prior evidence and the scheduled exam.
		t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-15T12:00:00Z") });
		const { createGoal, launchGoalSession, updateGoal } = await import("../src/server/goals.ts");
		const { buildTutorMemoryBriefForChat } = await import("../src/server/learner-memory.ts");
		const { stores } = await import("../src/server/stores.ts");

		const goal = createGoal({
			kind: "exam",
			title: "Chemieklausur Organik",
			subject: "Chemie",
			examDate: "2026-12-20",
			topics: ["Alkanole", "Fehling- und Tollens-Probe"],
		});
		updateGoal(goal.id, {
			scopeContract: {
				...goal.scopeContract,
				includedTopics: ["Alkanole", "Aldehyde", "Fehling- und Tollens-Probe"],
				excludedTopics: ["Aromaten", "Aminosäuren"],
				permittedAids: ["Periodensystem", "Nicht-programmierbarer Taschenrechner"],
			},
		});
		const node2 = goal.nodes[1]!;
		const comp2 = node2.competencyIds[0]!;

		// 1. Launch without prior knowledge -> German opening prompt & brief without verified prior evidence
		const launchNoPrior = launchGoalSession(goal.id, { nodeId: node2.id, mode: "teach" });
		assert.match(launchNoPrior.openingPrompt, /Erkläre mir|Chemieklausur Organik/);
		assert.match(launchNoPrior.openingPrompt, /Aromaten/);

		const chatNoPrior = stores.chatStore.getChat(launchNoPrior.chatId)!;
		const briefNoPrior = buildTutorMemoryBriefForChat(chatNoPrior)!;
		assert.ok(briefNoPrior);
		assert.match(briefNoPrior, /Study Plan & Exam Scope/);
		assert.match(briefNoPrior, /2026-12-20/);
		assert.match(briefNoPrior, /EXCLUDED topics.*Aromaten, Aminosäuren/);
		assert.match(briefNoPrior, /Permitted aids: Periodensystem, Nicht-programmierbarer Taschenrechner/);
		assert.match(briefNoPrior, /Current plan section: "Fehling- und Tollens-Probe"/);
		assert.match(briefNoPrior, /Session language: German \(Deutsch\)/);
		assert.match(briefNoPrior, /No verified prior evidence for this topic yet/);

		// 2. Record verified prior independent proof -> same lesson now signals verified prior knowledge
		stores.learnerStore.appendEvidence({
			id: "ev_prior_chem",
			dedupeKey: "test:a06:prior:chem",
			at: "2026-12-12T10:00:00Z",
			sourceKind: "practice",
			goalId: goal.id,
			roadmapNodeId: node2.id,
			subject: "Chemie",
			topic: "Fehling- und Tollens-Probe",
			competencyIds: [comp2],
			questionMode: "recall",
			promptSummary: "Erkläre die Tollens-Probe.",
			original: {
				outcome: "solved",
				rung: "R0",
				missClass: null,
				verdict: "Korrekt gelöst.",
				gradingMethod: "ai_assessment",
			},
			adjustments: [],
		});

		// Simulate post-compaction history (compaction summary marker replaces earlier messages)
		stores.chatStore.saveMessages(chatNoPrior.id, [
			{
				id: "cmp_1",
				role: "custom",
				customType: "compaction-summary",
				display: true,
				content: "Zusammenfassung bisheriger Züge.",
				details: { summary: "Zusammenfassung", cutIndex: 4 },
				timestamp: Date.now() - 10_000,
			} as unknown as LhMessage,
			newUserMessage("Weiter bitte."),
		]);

		const postCompactionChat = stores.chatStore.getChat(chatNoPrior.id)!;
		const briefWithPrior = buildTutorMemoryBriefForChat(postCompactionChat)!;
		assert.match(briefWithPrior, /Verified prior evidence exists below/);
		assert.match(briefWithPrior, /EXCLUDED topics.*Aromaten, Aminosäuren/);
		assert.match(briefWithPrior, /Permitted aids: Periodensystem/);
		assert.match(briefWithPrior, /2026-12-20/);

		// 3. Fresh Practice (memoryDisabled: true) with linked goal suppresses learner history but keeps neutral exam scope
		const freshBrief = buildTutorMemoryBrief({
			competencies: [],
			watchpoints: [
				{
					id: "wp_secret",
					subject: "Chemie",
					topic: "Fehling- und Tollens-Probe",
					competencyIds: [comp2],
					title: "Secret watchpoint",
					pattern: "Confuses reagents",
					missClass: "discrimination",
					status: "active",
					evidenceIds: [],
					source: "deterministic",
					createdAt: "2026-12-12T10:00:00Z",
					updatedAt: "2026-12-12T10:00:00Z",
				},
			],
			observations: [],
			learningContext: { goalId: goal.id, roadmapNodeId: node2.id, subject: "Chemie", memoryDisabled: true },
			goal: stores.goalsStore.getGoal(goal.id)!,
		})!;
		assert.ok(freshBrief);
		assert.match(freshBrief, /EXCLUDED topics.*Aromaten/);
		assert.ok(!freshBrief.includes("Secret watchpoint"), "Fresh Practice must still suppress learner history");
	});

	it("does not reset loop-breaker streak on send_to_user + tool error and surfaces a clear learner notice on loop break", async () => {
		const { createTeacherAgent, makeLoopSafetyBreaker } = await import("../src/agent/teacher-agent.ts");
		const { runPiTurn } = await import("../src/server/pi/ui-stream.ts");

		// 1. Unit check: send_to_user(ok) alongside quiz(error) counts as an error turn (never resets streak!)
		const breaker = makeLoopSafetyBreaker(5, 40);
		for (let i = 1; i <= 4; i++) {
			const res = breaker({
				toolResults: [
					{ toolName: SEND_TO_USER_TOOL, isError: false },
					{ toolName: "quiz", isError: true },
				],
			});
			assert.equal(res.stop, false, `step ${i} retries before hitting cap`);
		}
		const fifth = breaker({
			toolResults: [
				{ toolName: SEND_TO_USER_TOOL, isError: false },
				{ toolName: "quiz", isError: true },
			],
		});
		assert.equal(fifth.stop, true, "5th consecutive send_to_user + errored tool must trip loop breaker");
		assert.equal(fifth.kind, "consecutive_tool_errors");

		// 2. Real agent + ui-stream check: 5 consecutive invalid quiz calls emit a clear DE terminal error notice
		let callIdx = 0;
		const model = fakeModel();
		const engine: PiEngine = {
			model,
			level: "off",
			streamFn: () => {
				const stream = createAssistantMessageEventStream();
				callIdx++;
				const msg: AssistantMessage = {
					role: "assistant",
					content: [
						{
							type: "toolCall",
							id: `bad_quiz_${callIdx}`,
							name: "quiz",
							// Missing required fields -> triggers invalidInputResult (isError: true) every turn
							arguments: { question: "" } as any,
						},
					],
					api: model.api,
					provider: model.provider,
					model: model.id,
					usage: {
						input: 20,
						output: 10,
						cacheRead: 0,
						cacheWrite: 0,
						totalTokens: 30,
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
					},
					stopReason: "toolUse",
					timestamp: Date.now(),
				};
				queueMicrotask(() => {
					stream.push({ type: "done", reason: "toolUse", message: msg });
					stream.end(msg);
				});
				return stream;
			},
		};

		let loopNotice: string | undefined;
		const agent = createTeacherAgent(undefined, {
			engine,
			messages: [newUserMessage("Erkläre mir die Fehling-Probe.")],
			onLoopBreak: (info) => {
				loopNotice = formatLoopBreakerNotice(info.kind, "de");
			},
		});

		const receivedChunks: string[] = [];
		let finished = false;
		const handle = runPiTurn({
			agent,
			getTerminalNotice: () => loopNotice,
			onFinish: () => {
				finished = true;
			},
		});

		const reader = handle.subscribe().getReader();
		const decoder = new TextDecoder();
		while (true) {
			const { value, done } = await reader.read();
			if (done) break;
			receivedChunks.push(decoder.decode(value, { stream: true }));
		}

		assert.equal(finished, true);
		assert.ok(loopNotice, "onLoopBreak must fire on repeated tool errors");
		assert.match(loopNotice!, /wiederholten Werkzeugfehlern/);
		const wire = receivedChunks.join("");
		assert.ok(wire.includes('"type":"error"'), "SSE stream must deliver terminal error notice to connected views");
		assert.ok(wire.includes("wiederholten Werkzeugfehlern"));
	});

	it("keeps DE/EN language detection, recommendations opening prompts, and personal prompt overrides intact", async () => {
		const { composeInstructions } = await import("../src/agent/teacher-agent.ts");
		const { promptOverrides } = await import("../src/store/prompt-overrides.ts");

		// DE vs EN detection + opening prompts (including negative English STEM cognate regression cases)
		assert.equal(detectContentLanguage(["Chemieklausur Organik", "Chemie"]), "de");
		assert.equal(detectContentLanguage(["Säure-Base-Titration", "Chemie"]), "de");
		assert.equal(detectContentLanguage(["Calculus Midterm", "Mathematics"]), "en");
		assert.equal(detectContentLanguage(["Real Analysis", "Math"]), "en");
		assert.equal(detectContentLanguage(["Acid-Base Equilibrium", "Chemistry"]), "en");
		assert.equal(detectContentLanguage(["Definite Integral", "AP Calc"]), "en");
		assert.equal(detectContentLanguage(["Base 2 Conversion", "CS"]), "en");
		assert.equal(detectContentLanguage(["Fair Die Probability", "Math"]), "en");
		assert.equal(detectContentLanguage(["Alkane Nomenclature", "Chemistry"]), "en");

		const deOpen = buildSessionOpeningPrompt({
			mode: "blind_retest",
			topicTitle: "Fehling-Probe",
			subject: "Chemie",
			goalTitle: "Chemieklausur",
		});
		assert.match(deOpen, /unabhängig überprüfen|ohne Hinweise/);

		const enOpen = buildSessionOpeningPrompt({
			mode: "blind_retest",
			topicTitle: "Integration by Parts",
			subject: "Mathematics",
			goalTitle: "Calculus Midterm",
		});
		assert.match(enOpen, /check my knowledge|without hints/i);

		const recs = buildRecommendationsByBudget({
			competencies: [
				{
					id: "comp_de_1",
					subject: "Chemie",
					topic: "Fehling-Probe",
					title: "Fehling-Probe",
					aliases: [],
					goalIds: [],
					roadmapNodeIds: [],
					createdAt: "2026-12-10T10:00:00Z",
					updatedAt: "2026-12-10T10:00:00Z",
					state: {
						competencyId: "comp_de_1",
						masteryStatus: "with_hints",
						dueState: "blind_retest_due",
						independentProofCount: 0,
						totalEvidenceCount: 1,
						excludedEvidenceCount: 0,
						activeWatchpointCount: 0,
						explanation: "Mit Hilfe gelöst.",
					},
				},
			],
			watchpoints: [],
			goals: [],
			flashcards: { available: false, enabled: false, dueNow: 0, overdueCount: 0, totalCards: 0, decks: [] },
		});
		const blindRec = recs["10"].find((r) => r.kind === "blind_retest");
		assert.ok(blindRec && blindRec.launch.type === "create_session");
		assert.match(blindRec.launch.openingPrompt, /unabhängig überprüfen|ohne Hinweise/);

		// Prober + Teacher prompts carry M4 A06 doctrine while honoring personal overrides
		const proberDefault = composeInstructions("prober");
		assert.match(proberDefault, /Learner Memory Context|Study Plan/i);
		const teacherDefault = composeInstructions("teacher");
		assert.match(teacherDefault, /self-correct|first break|worked example/i);

		promptOverrides.writeOverride("prober/10-probe-doctrine.md", "CUSTOM PERSONAL PROBER OVERRIDE");
		try {
			const withOverride = composeInstructions("prober", { "prober/10-probe-doctrine.md": true });
			assert.ok(withOverride.includes("CUSTOM PERSONAL PROBER OVERRIDE"));
		} finally {
			promptOverrides.deleteOverride("prober/10-probe-doctrine.md");
		}
	});
});
