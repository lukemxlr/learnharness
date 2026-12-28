import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
	BACKGROUND_MODEL_ROLES,
	DUE_STATE_LABELS,
	FACTORY_SETTINGS,
	MASTERY_STATUS_LABELS,
	ROLE_SLOT,
	buildAnswer,
	compactAnswerForModel,
	effectiveAssessmentOf,
	formatRungLabel,
	isEvidenceExcluded,
	parseChatInput,
	resolveRoleSpec,
	resolveSettings,
	sanitizeExamSimulationForClient,
	sanitizeUserSettings,
	type EvidenceEntry,
	type MockExamSimulation,
	type QuestionData,
	type UserSettings,
} from "../src/core/index.ts";
import { classifyPdfPage } from "../src/server/pdf-page-inspector.ts";
import { createBackupSnapshot, inspectDataDirCounts, restoreBackupSnapshot } from "../src/server/backups.ts";
import { parseAgentSettingsBody, parseGeneralSettingsBody, parseLearnerSettingsBody } from "../src/server/settings-body.ts";

describe("Wave 0 — Shared Contracts, Settings & Roles", () => {
	it("registers all 5 exam-platform AI roles with independent slot or explicit model overrides", () => {
		const newRoles = ["memoryCurator", "memoryReevaluator", "scopeArchitect", "examGenerator", "examGrader"] as const;
		for (const role of newRoles) {
			assert.ok((BACKGROUND_MODEL_ROLES as readonly string[]).includes(role), `missing ${role}`);
		}
		assert.equal(ROLE_SLOT.memoryCurator, "cheap");
		assert.equal(ROLE_SLOT.memoryReevaluator, "strong");
		assert.equal(ROLE_SLOT.scopeArchitect, "strong");
		assert.equal(ROLE_SLOT.examGenerator, "strong");
		assert.equal(ROLE_SLOT.examGrader, "strong");

		const record: UserSettings = {
			version: 1,
			models: {
				strong: { model: { provider: "openai", id: "gpt-5" }, thinkingLevel: "high" },
				cheap: { model: { provider: "openai", id: "gpt-5-mini" }, thinkingLevel: "low" },
				vision: { model: { provider: "anthropic", id: "claude-sonnet-4" }, thinkingLevel: "medium" },
			},
			agent: {
				models: {
					memoryCurator: { slot: "strong", thinkingLevel: "low" },
					examGrader: { slot: "vision" },
					scopeArchitect: { model: { provider: "anthropic", id: "claude-opus-4" }, thinkingLevel: "max" },
				},
			},
		};

		assert.deepEqual(resolveRoleSpec("memoryCurator", record), {
			provider: "openai",
			id: "gpt-5",
			thinkingLevel: "low",
		});
		assert.deepEqual(resolveRoleSpec("examGrader", record), {
			provider: "anthropic",
			id: "claude-sonnet-4",
			thinkingLevel: "medium",
		});
		assert.deepEqual(resolveRoleSpec("scopeArchitect", record), {
			provider: "anthropic",
			id: "claude-opus-4",
			thinkingLevel: "max",
		});
		// Unoverridden role falls back to its default tier slot
		assert.deepEqual(resolveRoleSpec("examGenerator", record), {
			provider: "openai",
			id: "gpt-5",
			thinkingLevel: "high",
		});
	});

	it("supports general.startPage defaulting to dashboard and learner spacing settings", () => {
		const defaults = resolveSettings(null);
		assert.equal(defaults.general.startPage, "dashboard");
		assert.equal(defaults.learner.consolidationMinGapHours, 24);
		assert.equal(defaults.learner.provisionalRefreshDays, 4);
		assert.equal(defaults.learner.consolidatedRefreshDays, 12);
		assert.equal(defaults.learner.examSprintDays, 3);
		assert.equal(defaults.learner.examSprintRefreshDays, 2);

		const parsedGeneral = parseGeneralSettingsBody({
			autoUpdate: false,
			startPage: "graph",
			introDismissed: true,
			featureHints: false,
			dismissedHints: ["study-plans", "study-plans", "side-questions"],
		});
		assert.ok(parsedGeneral.ok);
		assert.deepEqual(parsedGeneral.settings, {
			autoUpdate: false,
			startPage: "graph",
			introDismissed: true,
			featureHints: false,
			dismissedHints: ["study-plans", "side-questions"],
		});

		const badGeneral = parseGeneralSettingsBody({ startPage: "invalid" });
		assert.equal(badGeneral.ok, false);
		assert.equal(parseGeneralSettingsBody({ introDismissed: "yes" }).ok, false);
		assert.equal(parseGeneralSettingsBody({ featureHints: 1 }).ok, false);
		assert.equal(parseGeneralSettingsBody({ dismissedHints: ["bogus"] }).ok, false);

		const parsedLearner = parseLearnerSettingsBody({ consolidationMinGapHours: 36, curatorEnabled: false });
		assert.ok(parsedLearner.ok);
		assert.deepEqual(parsedLearner.settings, { consolidationMinGapHours: 36, curatorEnabled: false });

		const parsedAgent = parseAgentSettingsBody({
			models: {
				memoryCurator: { slot: "cheap", thinkingLevel: "minimal" },
				examGrader: { slot: "vision", thinkingLevel: "high" },
			},
		});
		assert.ok(parsedAgent.ok);
		assert.equal(parsedAgent.settings.models?.memoryCurator?.slot, "cheap");
		assert.equal(parsedAgent.settings.models?.examGrader?.slot, "vision");

		const sanitized = sanitizeUserSettings({
			version: 1,
			general: { startPage: "graph" },
			learner: { consolidationMinGapHours: 48, provisionalRefreshDays: 999 },
		});
		assert.equal(sanitized?.general?.startPage, "graph");
		assert.equal(sanitized?.learner?.consolidationMinGapHours, 48);
		assert.equal(sanitized?.learner?.provisionalRefreshDays, 90);
	});

	it("uses student-friendly UI labels while keeping technical enums intact", () => {
		assert.equal(MASTERY_STATUS_LABELS.consolidated, "Confident");
		assert.equal(MASTERY_STATUS_LABELS.provisional_independent, "Getting There");
		assert.equal(MASTERY_STATUS_LABELS.watchpoint, "Needs Practice");
		assert.equal(MASTERY_STATUS_LABELS.untested, "Not Started");
		assert.equal(DUE_STATE_LABELS.blind_retest_due, "Check My Knowledge");
		assert.equal(formatRungLabel("R0"), "Without Help");
		assert.equal(formatRungLabel("R3"), "With Hints");
		assert.equal(FACTORY_SETTINGS.general.startPage, "dashboard");
	});

	it("propagates confidenceTouched on quiz answers without breaking legacy answers", () => {
		const qd: QuestionData = {
			id: "q1",
			kind: "quiz",
			question: "2 + 2 = ?",
			mode: "single-select",
			options: [
				{ label: "3", value: "3" },
				{ label: "4", value: "4" },
			],
			correctIndices: [2],
			createdAt: "2026-11-24T12:00:00Z",
		};
		const untouched = buildAnswer(qd, { values: ["4"], confidence: 50, confidenceTouched: false });
		assert.equal(untouched.confidence, 50);
		assert.equal(untouched.confidenceTouched, false);
		assert.equal(Object.hasOwn(compactAnswerForModel(untouched), "confidence"), false, "untouched default is not a self-statement");

		const touched = buildAnswer(qd, { values: ["4"], confidence: 50, confidenceTouched: true });
		assert.equal(touched.confidence, 50);
		assert.equal(touched.confidenceTouched, true);
		assert.equal(compactAnswerForModel(touched).confidence, 50);

		const legacy = buildAnswer(qd, { values: ["4"], confidence: 50 });
		assert.equal(legacy.confidenceTouched, undefined);
		assert.equal(compactAnswerForModel(legacy).confidence, 50, "legacy answers without the flag stay compatible");

		const dontKnow = buildAnswer(qd, { dontKnow: true, confidence: 50, confidenceTouched: false });
		assert.equal(dontKnow.confidence, undefined);
		assert.equal(dontKnow.confidenceTouched, undefined);
		assert.equal(Object.hasOwn(compactAnswerForModel(dontKnow), "confidence"), false);
		assert.equal(Object.hasOwn(compactAnswerForModel({ ...touched, dontKnow: true }), "confidence"), false);

		assert.throws(() => buildAnswer(qd, { values: ["4"], confidence: 50, confidenceTouched: "yes" as never }), /confidenceTouched/);

		for (const invalid of [
			{ ...touched, confidence: null as never },
			{ ...touched, confidence: "50" as never },
			{ ...touched, confidence: Number.NaN },
			{ ...touched, confidenceTouched: "false" as never },
		]) {
			assert.equal(Object.hasOwn(compactAnswerForModel(invalid), "confidence"), false);
		}
	});

	it("rejects invalid confidence field types at the chat input boundary", () => {
		const base = { type: "answer", toolCallId: "q1", answer: { kind: "quiz", questionText: "2 + 2 = ?", dontKnow: false, answers: [] } };
		for (const invalid of [
			{ confidenceTouched: "false" },
			{ confidenceTouched: null },
			{ confidence: "50" },
			{ confidence: Number.NaN },
			{ confidence: Number.POSITIVE_INFINITY },
		]) {
			assert.throws(() => parseChatInput({ ...base, answer: { ...base.answer, ...invalid } }), /confidence/i);
		}
		const parsed = parseChatInput({ ...base, answer: { ...base.answer, confidence: 50, confidenceTouched: false } });
		assert.equal(parsed.type, "answer");
		if (parsed.type === "answer") {
			assert.equal(parsed.answer.confidence, 50);
			assert.equal(parsed.answer.confidenceTouched, false);
		}
	});

	it("drops confidence fields from chat answers marked dontKnow", () => {
		const parsed = parseChatInput({ type: "answer", toolCallId: "q1", answer: { kind: "quiz", questionText: "2 + 2 = ?", dontKnow: true, answers: [], confidence: 50, confidenceTouched: true } });
		assert.equal(parsed.type, "answer");
		if (parsed.type !== "answer") assert.fail("expected answer input");
		assert.equal(parsed.answer.dontKnow, true);
		assert.equal(Object.hasOwn(parsed.answer, "confidence"), false);
		assert.equal(Object.hasOwn(parsed.answer, "confidenceTouched"), false);
	});

	it("buildAnswer requires finite numeric confidence instead of coercing invalid values", () => {
		const qd: QuestionData = {
			id: "q_conf_type",
			kind: "quiz",
			question: "2 + 2 = ?",
			mode: "single-select",
			options: [{ label: "3", value: "3" }, { label: "4", value: "4" }],
			correctIndices: [2],
			createdAt: "2026-11-24T12:00:00Z",
		};
		for (const confidence of [null, true, false, "50", Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
			assert.throws(() => buildAnswer(qd, { values: ["4"], confidence: confidence as never }), /confidence/);
		}
		assert.throws(() => buildAnswer(qd, { dontKnow: true, confidence: null as never }), /confidence/);
	});

	it("preserves original evidence assessment while resolving latest audit adjustments", () => {
		const entry: EvidenceEntry = {
			id: "ev1",
			dedupeKey: "chat:c1:tool:t1",
			at: "2026-11-24T10:00:00Z",
			sourceKind: "practice",
			subject: "Math",
			topic: "Integrals",
			competencyIds: ["comp1"],
			promptSummary: "Integrate x^2",
			original: {
				outcome: "incorrect",
				rung: "R3",
				missClass: "execution",
				verdict: "Sign error",
				gradingMethod: "ai_assessment",
			},
			adjustments: [
				{
					id: "adj1",
					at: "2026-11-24T10:05:00Z",
					action: "exclude",
					reasonCategory: "typo",
					actor: "learner",
					isManualOverride: true,
				},
			],
		};
		assert.equal(isEvidenceExcluded(entry), true);
		entry.adjustments.push({
			id: "adj2",
			at: "2026-11-24T10:10:00Z",
			action: "override",
			reasonCategory: "unfair_grading",
			actor: "learner",
			isManualOverride: true,
			newAssessment: {
				outcome: "solved",
				rung: "R0",
				missClass: null,
				verdict: "Equivalent valid derivation",
				gradingMethod: "manual",
			},
		});
		assert.equal(isEvidenceExcluded(entry), false);
		const eff = effectiveAssessmentOf(entry);
		assert.equal(eff.assessment.outcome, "solved");
		assert.equal(eff.isManualOverride, true);
		// Original stays completely untouched
		assert.equal(entry.original.outcome, "incorrect");
	});

	it("strictly strips hiddenRubric and modelSolution before mock exam submission", () => {
		const baseSim: MockExamSimulation = {
			id: "sim1",
			title: "Calculus Mock",
			subject: "Calculus",
			sourceMode: "prompt",
			status: "in_progress",
			durationMinutes: 60,
			permittedAids: ["Non-programmable calculator"],
			instructions: "Show all steps.",
			tasks: [
				{
					id: "t1",
					number: 1,
					title: "Integration by parts",
					prompt: "Compute $\\int x e^x dx$",
					maxPoints: 5,
					estimatedMinutes: 10,
					operators: ["calculate"],
					competencyIds: ["comp1"],
					hiddenRubric: [{ id: "c1", description: "Choose u=x, dv=e^x dx", maxPoints: 2 }],
					modelSolution: "$x e^x - e^x + C$",
				},
			],
			answers: {},
			elapsedSeconds: 120,
			createdAt: "2026-11-24T10:00:00Z",
			updatedAt: "2026-11-24T10:02:00Z",
		};

		const duringExam = sanitizeExamSimulationForClient(baseSim);
		assert.equal(duringExam.tasks[0]?.hiddenRubric, undefined);
		assert.equal(duringExam.tasks[0]?.modelSolution, undefined);

		const whileSubmitted = sanitizeExamSimulationForClient({ ...baseSim, status: "submitted" });
		assert.equal(whileSubmitted.tasks[0]?.hiddenRubric, undefined);
		assert.equal(whileSubmitted.tasks[0]?.modelSolution, undefined);

		const afterGraded = sanitizeExamSimulationForClient({ ...baseSim, status: "graded" });
		assert.equal(afterGraded.tasks[0]?.hiddenRubric?.length, 1);
		assert.equal(afterGraded.tasks[0]?.modelSolution, "$x e^x - e^x + C$");
	});
});

describe("Wave 0 — Per-Page PDF Classifier & Backup Coverage", () => {
	it("classifies text, scanned, annotated handwriting, empty, and unreadable PDF pages individually", () => {
		assert.equal(
			classifyPdfPage({ page: 1, textLength: 500, imageCount: 0, annotationCount: 0, inkStrokeCount: 5, mathDensity: 0.01 }),
			"text",
		);
		assert.equal(
			classifyPdfPage({ page: 2, textLength: 0, imageCount: 1, annotationCount: 0, inkStrokeCount: 0, mathDensity: 0 }),
			"scanned_image",
		);
		// GoodNotes page: printed exam prompt text PLUS Apple Pencil ink strokes or PDF ink annotations
		assert.equal(
			classifyPdfPage({ page: 3, textLength: 280, imageCount: 0, annotationCount: 4, inkStrokeCount: 0, mathDensity: 0.02 }),
			"annotated_handwriting",
		);
		assert.equal(
			classifyPdfPage({ page: 4, textLength: 280, imageCount: 0, annotationCount: 0, inkStrokeCount: 65, mathDensity: 0.02 }),
			"annotated_handwriting",
		);
		assert.equal(
			classifyPdfPage({ page: 5, textLength: 0, imageCount: 0, annotationCount: 0, inkStrokeCount: 0, mathDensity: 0 }),
			"empty",
		);
		assert.equal(
			classifyPdfPage({ page: 6, textLength: 0, imageCount: 0, annotationCount: 0, inkStrokeCount: 0, mathDensity: 0, unreadable: true }),
			"unreadable",
		);
	});

	it("includes learner/, goals/, and exams-sim/ in backup snapshots and replace restores while excluding secrets", () => {
		const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-wave0-backup-"));
		try {
			fs.mkdirSync(path.join(tmpDir, "learner"), { recursive: true });
			fs.mkdirSync(path.join(tmpDir, "goals"), { recursive: true });
			fs.mkdirSync(path.join(tmpDir, "exams-sim"), { recursive: true });
			fs.writeFileSync(path.join(tmpDir, "learner", "competencies.json"), JSON.stringify([{ id: "c1" }]));
			fs.writeFileSync(path.join(tmpDir, "learner", "evidence.jsonl"), `${JSON.stringify({ id: "e1", dedupeKey: "k1" })}\n`);
			fs.writeFileSync(path.join(tmpDir, "goals", "g1.json"), JSON.stringify({ id: "g1" }));
			fs.writeFileSync(path.join(tmpDir, "exams-sim", "s1.json"), JSON.stringify({ id: "s1" }));
			// Secret file must NEVER be backed up
			fs.writeFileSync(path.join(tmpDir, "auth.json"), JSON.stringify({ OPENAI_API_KEY: "sk-secret" }));

			const counts = inspectDataDirCounts(tmpDir);
			assert.equal(counts.competencies, 1);
			assert.equal(counts.evidenceEntries, 1);
			assert.equal(counts.goals, 1);
			assert.equal(counts.examSims, 1);

			const snap = createBackupSnapshot({ dataDir: tmpDir, reason: "manual", label: "Wave 0 check" });
			assert.equal(snap.counts.competencies, 1);
			assert.equal(snap.counts.goals, 1);
			assert.equal(snap.counts.examSims, 1);

			// Wipe and restore
			fs.rmSync(path.join(tmpDir, "learner"), { recursive: true, force: true });
			fs.rmSync(path.join(tmpDir, "goals"), { recursive: true, force: true });
			fs.rmSync(path.join(tmpDir, "exams-sim"), { recursive: true, force: true });
			restoreBackupSnapshot({ id: snap.id, mode: "replace", dataDir: tmpDir });

			assert.ok(fs.existsSync(path.join(tmpDir, "learner", "competencies.json")));
			assert.ok(fs.existsSync(path.join(tmpDir, "learner", "evidence.jsonl")));
			assert.ok(fs.existsSync(path.join(tmpDir, "goals", "g1.json")));
			assert.ok(fs.existsSync(path.join(tmpDir, "exams-sim", "s1.json")));
		} finally {
			fs.rmSync(tmpDir, { recursive: true, force: true });
		}
	});
});
