import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import {
	deriveCompetencyState,
	isIndependentFreeRecallProof,
	isIndependentUnassistedProof,
	resolveSettings,
	type CompetencyRecord,
	type EvidenceEntry,
} from "../src/core/index.ts";

// Isolate LH_DATA_DIR BEFORE loading any config/agent/server/store modules so repo/data is never touched.
const isolatedDataDir = mkdtempSync(join(tmpdir(), "lh-ws1-"));
process.env.LH_DATA_DIR = isolatedDataDir;
const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { closeAllAppDbs } = await import("../src/store/sqlite/db.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
const boot = bootstrapProfileStorage(isolatedDataDir);
assert.equal(boot.ok, true, boot.ok ? "" : `bootstrap failed (${boot.code}): ${boot.error}`);
after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	rmSync(isolatedDataDir, { recursive: true, force: true });
});

describe("WS-1 Mastery Engine Semantics & Legacy Repair", () => {
	it("treats free-recall explain proofs as provisional_independent (never with_hints) and never consolidated alone", () => {
		const comp: CompetencyRecord = {
			id: "comp_fr_1",
			subject: "Physics",
			topic: "Newton's Second Law",
			title: "Newton's Second Law",
			aliases: [],
			goalIds: [],
			roadmapNodeIds: [],
			createdAt: "2026-11-01T10:00:00Z",
			updatedAt: "2026-11-01T10:00:00Z",
		};

		const makeExplain = (id: string, at: string): EvidenceEntry => ({
			id,
			dedupeKey: `k_${id}`,
			at,
			sourceKind: "explain",
			subject: "Physics",
			topic: "Newton's Second Law",
			competencyIds: [comp.id],
			questionMode: "free_recall",
			promptSummary: "Explain F = m * a in your own words.",
			original: {
				outcome: "solved",
				rung: "R0",
				missClass: null,
				verdict: "Clear independent explanation.",
				gradingMethod: "ai_assessment",
			},
			adjustments: [],
		});

		const ev1 = makeExplain("ev_fr_1", "2026-11-02T10:00:00Z");
		const ev2 = makeExplain("ev_fr_2", "2026-11-05T10:00:00Z");
		const ev3 = makeExplain("ev_fr_3", "2026-11-08T10:00:00Z");

		assert.equal(isIndependentFreeRecallProof(ev1), true);
		assert.equal(isIndependentUnassistedProof(ev1), false, "free-recall must never count as a consolidated application proof");

		const state = deriveCompetencyState(comp, [ev1, ev2, ev3], [], undefined, {
			now: new Date("2026-11-09T10:00:00Z"),
		});
		assert.equal(
			state.masteryStatus,
			"provisional_independent",
			"Independent free-recall must reach provisional_independent (not with_hints) and stay capped below consolidated",
		);
		assert.equal(state.independentProofCount, 0);

		// Adding 2 spaced independent practice proofs promotes to consolidated
		const makePractice = (id: string, at: string): EvidenceEntry => ({
			id,
			dedupeKey: `k_${id}`,
			at,
			sourceKind: "practice",
			subject: "Physics",
			topic: "Newton's Second Law",
			competencyIds: [comp.id],
			questionMode: "composition",
			promptSummary: "Compute acceleration of a 4kg block under 12N net force.",
			original: { outcome: "solved", rung: "R0", missClass: null, verdict: "Solved cleanly.", gradingMethod: "ai_assessment" },
			adjustments: [],
		});
		const consolidated = deriveCompetencyState(
			comp,
			[ev1, makePractice("ev_p1", "2026-11-09T10:00:00Z"), makePractice("ev_p2", "2026-11-11T10:00:00Z")],
			[],
			undefined,
			{ now: new Date("2026-11-12T10:00:00Z") },
		);
		assert.equal(consolidated.masteryStatus, "consolidated");
	});

	it("rejects model-authored outcome='dismissed' in concludeTool and arms grade_recall only in free-recall mode", async () => {
		const { concludeTool } = await import("../src/agent/tools/practice.ts");
		const { createTeacherTools } = await import("../src/agent/tools.ts");
		const gate = { problemActive: true };
		const tool = concludeTool(gate);
		const res = await tool.execute("tc_1", {
			outcome: "dismissed",
			verdict: "Skipped",
			rung: null,
			missClass: null,
			retest: false,
		});
		assert.equal((res.details as any)?.invalidInput ?? true, true);
		assert.equal(gate.problemActive, true, "rejected dismissed conclude must keep problem active");

		const dummyCtx = {
			chatId: "c1",
			jobStore: {} as any,
			spawn: () => {},
			getPlan: () => null,
			savePlan: () => {},
			resolveImage: () => null,
		} as any;
		const choiceTools = createTeacherTools(dummyCtx, { explain: false });
		assert.equal("grade_recall" in choiceTools, false);
		const freeTools = createTeacherTools(dummyCtx, { explain: true });
		assert.equal("grade_recall" in freeTools, true);
		assert.equal("explain" in freeTools, true);
		const grade = await freeTools.grade_recall!.execute("tc_grade", { outcome: "solved", verdict: "  Accurate explanation.  " });
		assert.deepEqual(grade.details, {
			recorded: true, toolCallId: null, outcome: "solved", missClass: null, verdict: "Accurate explanation.",
		});
	});

	it("sets default examSprintRefreshDays to 2 (strictly tighter than provisionalRefreshDays)", () => {
		const settings = resolveSettings(null);
		assert.equal(settings.learner.examSprintRefreshDays, 2);
		assert.ok(settings.learner.examSprintRefreshDays < settings.learner.provisionalRefreshDays);
	});

	it("enforces fail-closed rung, errored-conclude filtering, diagnostic probe/predict immunity, contrast_drill targeting, grade_recall, plugin-question, and conservative legacy repair", async () => {
		const { stores } = await import("../src/server/stores.ts");
		const {
			ensureCompetency,
			getLearnerMemorySnapshot,
			recordTurnEvidence,
			repairLegacyLearnerEvidence,
		} = await import("../src/server/learner-memory.ts");

			// 1. Diagnostic probe / predict immunity
			const compDiag = ensureCompetency({ subject: "Math", topic: "Derivatives", title: "Derivatives" });
			const diagChat = stores.chatStore.createChat("Derivatives", undefined, {
				subject: "Math",
				topic: "Derivatives",
				competencyIds: [compDiag.id],
			});
			stores.chatStore.saveMessages(diagChat.id, [
				{
					id: "m_p1",
					role: "assistant",
					stopReason: "toolUse",
					timestamp: Date.parse("2026-11-10T10:00:00Z"),
					content: [{ type: "toolCall", id: "tc_probe_1", name: "probe", arguments: { question: "Warmup?" } }],
				},
				{
					id: "m_p2",
					role: "toolResult",
					toolCallId: "tc_probe_1",
					toolName: "probe",
					content: [{ type: "text", text: "Wrong" }],
					details: { kind: "quiz", tool: "probe", questionText: "Warmup?", correct: false, dontKnow: false, answers: [] },
					timestamp: Date.parse("2026-11-10T10:01:00Z"),
				},
				{
					id: "m_p3",
					role: "assistant",
					stopReason: "toolUse",
					timestamp: Date.parse("2026-11-10T10:02:00Z"),
					content: [{ type: "toolCall", id: "tc_pred_1", name: "quiz", arguments: { type: "predict", question: "Guess next?" } }],
				},
				{
					id: "m_p4",
					role: "toolResult",
					toolCallId: "tc_pred_1",
					toolName: "quiz",
					content: [{ type: "text", text: "Wrong guess" }],
					details: { kind: "quiz", tool: "quiz", questionType: "predict", questionText: "Guess next?", correct: false, dontKnow: false, answers: [] },
					timestamp: Date.parse("2026-11-10T10:03:00Z"),
				},
			] as any);
			recordTurnEvidence(stores.chatStore.getChat(diagChat.id)!);
			let snap = getLearnerMemorySnapshot(new Date("2026-11-10T12:00:00Z"));
			const diagState = snap.competencies.find((c) => c.id === compDiag.id)!.state;
			assert.equal(diagState.masteryStatus, "untested", "Diagnostic probe/predict misses must NOT degrade mastery to watchpoint");
			assert.equal(snap.watchpoints.filter((w) => w.competencyIds.includes(compDiag.id)).length, 0);

			// 2. Errored/aborted conclude + fail-closed missing rung
			const compPrac = ensureCompetency({ subject: "Math", topic: "Chain Rule", title: "Chain Rule" });
			const pracChat = stores.chatStore.createChat("Chain Rule", "practice", {
				subject: "Math",
				topic: "Chain Rule",
				competencyIds: [compPrac.id],
			});
			stores.chatStore.saveMessages(pracChat.id, [
				{
					id: "mp_1",
					role: "assistant",
					stopReason: "aborted",
					timestamp: Date.parse("2026-11-10T11:00:00Z"),
					content: [
						{ type: "toolCall", id: "tc_aborted", name: "conclude", arguments: { outcome: "solved", rung: "R0", missClass: null, verdict: "Aborted" } },
					],
				},
				{
					id: "mp_2",
					role: "assistant",
					stopReason: "toolUse",
					timestamp: Date.parse("2026-11-10T11:01:00Z"),
					content: [
						{ type: "toolCall", id: "tc_errored", name: "conclude", arguments: { outcome: "solved", rung: "R0", missClass: null, verdict: "Rejected" } },
					],
				},
				{
					id: "mp_3",
					role: "toolResult",
					toolCallId: "tc_errored",
					toolName: "conclude",
					isError: true,
					content: [{ type: "text", text: "no active problem" }],
					timestamp: Date.parse("2026-11-10T11:01:01Z"),
				},
				{
					id: "mp_4",
					role: "assistant",
					stopReason: "stop",
					timestamp: Date.parse("2026-11-10T11:05:00Z"),
					content: [
						{ type: "toolCall", id: "tc_missing_rung", name: "conclude", arguments: { outcome: "solved", verdict: "Forgot rung field" } },
					],
				},
				{ id: "tc_missing_rung-ack", role: "toolResult", toolCallId: "tc_missing_rung", toolName: "conclude", isError: false, content: [], timestamp: Date.now() },
			] as any);
			recordTurnEvidence(stores.chatStore.getChat(pracChat.id)!);
			snap = getLearnerMemorySnapshot(new Date("2026-11-10T12:00:00Z"));
			const pracEvs = snap.evidence.filter((e) => e.chatId === pracChat.id);
			assert.equal(pracEvs.length, 1, "Aborted and isError conclude calls must be ignored");
			assert.equal(pracEvs[0]!.toolCallId, "tc_missing_rung");
			assert.equal(pracEvs[0]!.original.outcome, "solved_with_hints", "Missing rung on solved must fail closed to solved_with_hints");
			assert.equal(pracEvs[0]!.original.rung, "R1");

			// 3. Multi-competency contrast_drill targeting + fail-closed on ambiguity
			const compA = ensureCompetency({ subject: "Calculus", topic: "Product Rule", title: "Product Rule" });
			const compB = ensureCompetency({ subject: "Calculus", topic: "Quotient Rule", title: "Quotient Rule" });
			stores.learnerStore.saveWatchpoints([
				...stores.learnerStore.listWatchpoints(),
				{
					id: "wp_compA",
					subject: "Calculus",
					topic: "Product Rule",
					competencyIds: [compA.id],
					title: "Product Rule gap",
					pattern: "Missed second term",
					missClass: "execution",
					status: "active",
					evidenceIds: [],
					createdAt: "2026-11-09T10:00:00Z",
					updatedAt: "2026-11-09T10:00:00Z",
					source: "curator",
				},
				{
					id: "wp_compB",
					subject: "Calculus",
					topic: "Quotient Rule",
					competencyIds: [compB.id],
					title: "Quotient Rule gap",
					pattern: "Sign error in numerator",
					missClass: "execution",
					status: "active",
					evidenceIds: [],
					createdAt: "2026-11-09T10:00:00Z",
					updatedAt: "2026-11-09T10:00:00Z",
					source: "curator",
				},
			]);

			const cdChat = stores.chatStore.createChat("Contrast Drill", "practice", {
				subject: "Calculus",
				topic: "Product vs Quotient",
				competencyIds: [compA.id, compB.id],
				sessionIntent: "contrast_drill",
			});
			stores.chatStore.saveMessages(cdChat.id, [
				{
					id: "cd_1",
					role: "assistant",
					stopReason: "toolUse",
					timestamp: Date.parse("2026-11-10T13:00:00Z"),
					content: [{ type: "toolCall", id: "cd_prob_1", name: "problem", arguments: { statement: "Differentiate x*sin(x)", target: ["Product Rule"] } }],
				},
				{ id: "cd_prob_1-ack", role: "toolResult", toolCallId: "cd_prob_1", toolName: "problem", isError: false, content: [], timestamp: Date.now() },
				{ id: "cd_prob_1-ans", role: "custom", customType: "practice-thinking", details: { problemCallId: "cd_prob_1", text: "sin(x) + x*cos(x)" }, timestamp: Date.parse("2026-11-10T13:01:00Z") },
				{
					id: "cd_2",
					role: "assistant",
					stopReason: "stop",
					timestamp: Date.parse("2026-11-10T13:02:00Z"),
					content: [{ type: "toolCall", id: "cd_conc_1", name: "conclude", arguments: { outcome: "solved", rung: "R0", missClass: null, verdict: "Clean product rule" } }],
				},
				{ id: "cd_conc_1-ack", role: "toolResult", toolCallId: "cd_conc_1", toolName: "conclude", isError: false, content: [], timestamp: Date.now() },
				{
					id: "cd_3",
					role: "assistant",
					stopReason: "toolUse",
					timestamp: Date.parse("2026-11-10T13:03:00Z"),
					content: [{ type: "toolCall", id: "cd_prob_2", name: "problem", arguments: { statement: "Differentiate unknown" } }],
				},
				{ id: "cd_prob_2-ack", role: "toolResult", toolCallId: "cd_prob_2", toolName: "problem", isError: false, content: [], timestamp: Date.now() },
				{
					id: "cd_4",
					role: "assistant",
					stopReason: "stop",
					timestamp: Date.parse("2026-11-10T13:05:00Z"),
					content: [{ type: "toolCall", id: "cd_conc_2", name: "conclude", arguments: { outcome: "solved", rung: "R0", missClass: null, verdict: "Ambiguous target" } }],
				},
				{ id: "cd_conc_2-ack", role: "toolResult", toolCallId: "cd_conc_2", toolName: "conclude", isError: false, content: [], timestamp: Date.now() },
			] as any);
			recordTurnEvidence(stores.chatStore.getChat(cdChat.id)!);
			const wpsAfterCd = stores.learnerStore.listWatchpoints();
			assert.equal(wpsAfterCd.find((w) => w.id === "wp_compA")?.status, "resolved", "Targeted watchpoint A should resolve");
			assert.equal(wpsAfterCd.find((w) => w.id === "wp_compB")?.status, "active", "Unrelated watchpoint B MUST stay active!");
			const ambigEv = stores.learnerStore.readEvidence().find((e) => e.toolCallId === "cd_conc_2");
			assert.deepEqual(ambigEv?.competencyIds, [], "Ambiguous multi-comp contrast_drill must fail closed with empty competencyIds");

			// 4. grade_recall + deterministic plugin-question
			const compCode = ensureCompetency({ subject: "CS", topic: "Recursion", title: "Recursion" });
			const teachChat = stores.chatStore.createChat("Recursion", undefined, {
				subject: "CS",
				topic: "Recursion",
				competencyIds: [compCode.id],
			});
			const occurrence = { messageId: "tc_p1", contentIndex: 0, toolCallId: "code_1", toolName: "coding_question" };
			const input = { question: "Implement factorial(n)", type: "check", nodeId: "node", payload: {} };
			stores.chatStore.saveMessages(teachChat.id, [
				{
					id: "tc_e1",
					role: "assistant",
					stopReason: "toolUse",
					timestamp: Date.parse("2026-11-10T14:00:00Z"),
					content: [{ type: "toolCall", id: "exp_1", name: "explain", arguments: { question: "What is a base case?" } }],
				},
				{
					id: "tc_e2",
					role: "toolResult",
					toolCallId: "exp_1",
					toolName: "explain",
					content: [{ type: "text", text: "Stops recursion" }],
					details: { kind: "explain", questionText: "What is a base case?", text: "A condition where recursion stops.", dontKnow: false },
					timestamp: Date.parse("2026-11-10T14:01:00Z"),
				},
				{
					id: "tc_e3",
					role: "assistant",
					stopReason: "stop",
					timestamp: Date.parse("2026-11-10T14:01:30Z"),
					content: [{ type: "toolCall", id: "gr_1", name: "grade_recall", arguments: { toolCallId: "exp_1", outcome: "solved", verdict: "Accurate base case explanation." } }],
				},
				{ id: "gr_1-ack", role: "toolResult", toolCallId: "gr_1", toolName: "grade_recall", isError: false, content: [], timestamp: Date.now() },
				{
					id: "tc_p1",
					role: "assistant",
					stopReason: "toolUse",
					timestamp: Date.parse("2026-11-10T14:05:00Z"),
					content: [{ type: "toolCall", id: "code_1", name: "coding_question", arguments: input }],
					lhQuestions: { "0": {
						occurrence, questionId: "q1", pluginId: "coding-questions", typeId: "coding", contractVersion: 1,
						protocolVersion: 2, variant: "teach", label: "Coding", input,
						questionSchema: { type: "object" }, answerSchema: { type: "string" },
						showThinking: true, requiresAnswerRefinement: false, requiresGrading: true,
					} },
				},
				{
					id: "tc_p2",
					lhQuestionOccurrence: occurrence,
					role: "toolResult",
					toolCallId: "code_1",
					toolName: "coding_question",
					content: [{ type: "text", text: "passed" }],
					details: {
						kind: "plugin-question",
						questionId: "q1",
						pluginId: "coding-questions",
						typeId: "coding",
						contractVersion: 1,
						answer: "function fact(n){return n<=1?1:n*fact(n-1);}",
						grading: { result: { status: "passed", exitCode: 0, stdout: "OK", stderr: "", stdoutTruncated: false, stderrTruncated: false } },
						answeredAt: "2026-11-10T14:06:00Z",
					},
					timestamp: Date.parse("2026-11-10T14:06:00Z"),
				},
			] as any);
			recordTurnEvidence(stores.chatStore.getChat(teachChat.id)!);
			snap = getLearnerMemorySnapshot(new Date("2026-11-10T15:00:00Z"));
			const expEv = snap.evidence.find((e) => e.toolCallId === "exp_1");
			assert.equal(expEv?.adjustments.length, 1);
			assert.equal(expEv?.adjustments[0]!.newAssessment?.outcome, "solved");
			const codeEv = snap.evidence.find((e) => e.toolCallId === "code_1");
			assert.equal(codeEv?.original.outcome, "solved");
			assert.equal(codeEv?.original.gradingMethod, "deterministic");

			// 5. Conservative legacy repair + watchpoint reopening + idempotency
			// Flush any background lazy repair scheduled by earlier snapshot reads before seeding legacy fixtures
			await repairLegacyLearnerEvidence({ now: new Date("2026-11-10T15:30:00Z") });
			const compLegA = ensureCompetency({ subject: "Bio", topic: "Mitosis", title: "Mitosis" });
			const compLegB = ensureCompetency({ subject: "Bio", topic: "Meiosis", title: "Meiosis" });

			// Seed a corrupted pre-v0.8.0 contrast_drill entry without chat (unverifiable) that falsely resolved wp_legB
			const badLegacyEv: EvidenceEntry = {
				id: "ev_legacy_cd_unverifiable",
				dedupeKey: "legacy:cd:1",
				at: "2026-11-08T10:00:00Z",
				sourceKind: "practice",
				chatId: "deleted_chat_404",
				toolCallId: "legacy_conc_1",
				subject: "Bio",
				topic: "Mitosis vs Meiosis",
				competencyIds: [compLegA.id, compLegB.id],
				isContrastDrill: true,
				promptSummary: "Old contrast drill",
				original: { outcome: "solved", rung: "R0", missClass: null, verdict: "Solved", gradingMethod: "ai_assessment" },
				adjustments: [],
			};
			stores.learnerStore.appendEvidence(badLegacyEv);
			stores.learnerStore.saveWatchpoints([
				...stores.learnerStore.listWatchpoints(),
				{
					id: "wp_leg_falsely_resolved",
					subject: "Bio",
					topic: "Meiosis",
					competencyIds: [compLegB.id],
					title: "Meiosis crossover error",
					pattern: "Confused prophase I",
					missClass: "discrimination",
					status: "resolved",
					resolvedByEvidenceId: badLegacyEv.id,
					resolvedAt: badLegacyEv.at,
					evidenceIds: [],
					createdAt: "2026-11-07T10:00:00Z",
					updatedAt: "2026-11-08T10:00:00Z",
					source: "curator",
				},
			]);

			const repair1 = await repairLegacyLearnerEvidence({ force: true, now: new Date("2026-11-10T16:00:00Z") });
			assert.equal(repair1.ran, true);
			assert.equal(repair1.contrastUnverifiableExcluded, 1);
			assert.equal(repair1.watchpointsReopened, 1, "Falsely resolved watchpoint must be reopened!");
			const reopenedWp = stores.learnerStore.listWatchpoints().find((w) => w.id === "wp_leg_falsely_resolved");
			assert.equal(reopenedWp?.status, "active");
			assert.equal(reopenedWp?.resolvedByEvidenceId, undefined);

			// Second run without force must be strictly idempotent
			const repair2 = await repairLegacyLearnerEvidence();
			assert.equal(repair2.ran, false);
	});
});
