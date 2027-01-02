import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import { fauxAssistantMessage, fauxToolCall, type JsonObject } from "@earendil-works/pi-ai";

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lh-e06-"));
const dataDir = path.join(tempRoot, "profile");
const authFile = path.join(tempRoot, "auth.json");
fs.mkdirSync(dataDir, { recursive: true });
fs.writeFileSync(authFile, "{}\n");

process.env.LH_DATA_DIR = dataDir;
process.env.LH_AUTH_FILE = authFile;

const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const boot = bootstrapProfileStorage(dataDir);
assert.equal(boot.ok, true, boot.ok ? "" : boot.error);

const { closeAllAppDbs } = await import("../src/store/sqlite/db.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
const core = await import("../src/core/index.ts");
const server = await import("../src/server/index.ts");
const { stores } = await import("../src/server/stores.ts");
const { applyCuratorDiff } = await import("../src/server/learner-memory.ts");

after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	fs.rmSync(tempRoot, { recursive: true, force: true });
});

function makeEvidence(overrides: Partial<import("../src/core/index.ts").EvidenceEntry> & { id: string; at: string; subject: string; topic: string }) {
	return {
		dedupeKey: `dedupe-${overrides.id}`,
		sourceKind: "practice" as const,
		competencyIds: [`comp_${overrides.subject.toLowerCase()}`],
		promptSummary: `Task in ${overrides.topic}`,
		original: {
			outcome: "incorrect" as const,
			rung: "R0" as const,
			missClass: "execution" as const,
			verdict: "Sign dropped while expanding.",
			gradingMethod: "ai_assessment" as const,
		},
		adjustments: [],
		...overrides,
	};
}

describe("E06 recurring error patterns (core + server + backup)", () => {
	beforeEach(() => {
		server.clearPersonalProfile("all");
	});

	it("surfaces cross-topic and cross-subject recurring causes as unconfirmed hypotheses with linked examples and skips singletons/excluded evidence", () => {
		const evMath = makeEvidence({
			id: "ev_math_sign",
			at: "2026-12-10T10:00:00.000Z",
			subject: "Mathematics",
			topic: "Quadratic Equations",
			promptSummary: "Expand -(x - 3)^2",
			original: { outcome: "incorrect", rung: "R0", missClass: "execution", verdict: "Sign error", gradingMethod: "ai_assessment" },
		});
		const evPhys = makeEvidence({
			id: "ev_phys_sign",
			at: "2026-12-11T10:00:00.000Z",
			subject: "Physics",
			topic: "Kinematics",
			promptSummary: "Compute deceleration with negative a",
			original: { outcome: "incorrect", rung: "R0", missClass: "execution", verdict: "Sign error in v = v0 + at", gradingMethod: "ai_assessment" },
		});
		const evExcluded = makeEvidence({
			id: "ev_excl_method",
			at: "2026-12-12T10:00:00.000Z",
			subject: "Physics",
			topic: "Optics",
			promptSummary: "Lens equation",
			original: { outcome: "incorrect", rung: "R0", missClass: "discrimination", verdict: "Wrong formula", gradingMethod: "ai_assessment" },
			adjustments: [
				{
					id: "adj_1",
					at: "2026-12-12T11:00:00.000Z",
					action: "exclude",
					reasonCategory: "ui_issue",
					actor: "learner",
					isManualOverride: false,
				},
			],
		});
		const evSingleMethod = makeEvidence({
			id: "ev_single_method",
			at: "2026-12-13T10:00:00.000Z",
			subject: "Mathematics",
			topic: "Integrals",
			promptSummary: "Choose substitution vs parts",
			original: { outcome: "incorrect", rung: "R0", missClass: "discrimination", verdict: "Wrong technique", gradingMethod: "ai_assessment" },
		});

		const notes: import("../src/core/index.ts").ErrorNote[] = [
			{
				id: "11111111-1111-4111-8111-111111111111",
				task: "Expand -(x - 3)^2",
				evidenceId: "ev_math_sign",
				updatedAt: "2026-12-10T10:05:00.000Z",
				causes: ["Calculation", "Sign flip"],
				correction: "Keep brackets around (x-3)^2 first.",
				files: [],
			},
			{
				id: "22222222-2222-4222-8222-222222222222",
				task: "Balance redox half-reaction",
				updatedAt: "2026-12-12T09:00:00.000Z",
				causes: ["Sign flip"],
				correction: "Check electron sign on both sides.",
				files: [],
			},
		];

		const patterns = core.detectRecurringErrorPatterns(notes, [evMath, evPhys, evExcluded, evSingleMethod], []);

		const calc = patterns.find((p) => p.causeKey === "calculation");
		assert.ok(calc, "Calculation should recur across Math note/evidence + Physics evidence without double-counting ev_math_sign");
		assert.equal(calc.status, "unconfirmed");
		assert.equal(calc.examples.length, 2);
		assert.deepEqual(calc.subjects.sort(), ["Mathematics", "Physics"]);
		assert.ok(calc.examples.some((ex) => ex.evidenceId === "ev_math_sign"));
		assert.ok(calc.examples.some((ex) => ex.evidenceId === "ev_phys_sign"));

		const signFlip = patterns.find((p) => p.causeKey === "sign flip");
		assert.ok(signFlip, "Custom cause 'Sign flip' should recur across 2 error notes");
		assert.equal(signFlip.status, "unconfirmed");
		assert.equal(signFlip.examples.length, 2);

		const method = patterns.find((p) => p.causeKey === "method");
		assert.equal(method, undefined, "Excluded evidence must not turn a singleton cause into a recurring pattern");
	});

	it("persists pattern confirm/edit/dismiss decisions and ensures rejecting never alters profile preferences", () => {
		const initialProfile = server.savePersonalProfile({
			...server.getPersonalProfile(),
			preferences: { freeformNotes: "Keep explanations brief", explanationDepth: "concise" },
		});

		const confirmed = server.saveErrorPatternDecision({
			causeKey: "sign flip",
			status: "confirmed",
			label: "Sign flips under minus signs",
			note: "Double-check brackets before distributing.",
		});
		assert.equal(confirmed.status, "confirmed");
		assert.equal(confirmed.label, "Sign flips under minus signs");

		const dismissed = server.saveErrorPatternDecision({
			causeKey: "calculation",
			status: "dismissed",
			label: "Calculation",
		});
		assert.equal(dismissed.status, "dismissed");

		const listed = server.listErrorPatternDecisions();
		assert.equal(listed.length, 2);

		const afterProfile = server.getPersonalProfile();
		assert.deepEqual(afterProfile.preferences, initialProfile.preferences, "Dismissing or confirming a pattern must not alter profile preferences");
		assert.equal(afterProfile.updatedAt, initialProfile.updatedAt);
	});
});

describe("E06 personal strategies, tutor isolation, non-causal trends, and C03 proposals", () => {
	beforeEach(() => {
		server.clearPersonalProfile("all");
	});

	it("supports creating, editing, deactivating, counting usage, and rating subjective benefit completely without tutor or sharing", () => {
		server.changeTutorContext({ action: "share", enabled: false });
		server.changeTutorContext({ action: "manualOnly", enabled: true });

		const createdAt = "2026-12-15T10:00:00.000Z";
		const saved = server.savePersonalProfile({
			...server.getPersonalProfile(),
			preferences: {
				strategies: [
					{
						id: "strat_box_signs",
						description: "Circle negative signs before expanding brackets.",
						scopeKind: "subjects",
						subjects: ["Mathematics", "Physics"],
						taskType: "Algebraic manipulation",
						active: true,
						origin: "self",
						usageCount: 3,
						lastUsedAt: "2026-12-18T12:00:00.000Z",
						subjectiveRating: "helpful",
						subjectiveNote: "Helps me slow down on sign steps.",
						createdAt,
						updatedAt: "2026-12-18T12:00:00.000Z",
					},
				],
			},
		});

		assert.equal(saved.preferences.strategies?.length, 1);
		const strategy = saved.preferences.strategies![0]!;
		assert.equal(strategy.usageCount, 3);
		assert.equal(strategy.subjectiveRating, "helpful");
		assert.equal(core.isPersonalProfileEmpty(saved), false);

		// Tutor sharing is off: nothing leaks to tutor even though strategy is active and usable locally
		const chat = stores.chatStore.createChat("Math Practice", "practice", { subject: "Mathematics" });
		assert.doesNotMatch(server.buildTutorMemoryBriefForChat(chat) ?? "", /Circle negative signs/);

		// Validation rejects malformed strategies
		assert.equal(
			core.parsePersonalProfileBody({
				preferences: {
					strategies: [
						{
							id: "bad_1",
							description: "   ",
							scopeKind: "all",
							subjects: [],
							active: true,
							origin: "self",
							usageCount: 0,
							subjectiveRating: "unrated",
							createdAt,
							updatedAt: createdAt,
						},
					],
				},
			}).ok,
			false,
		);
		assert.equal(
			core.parsePersonalProfileBody({
				preferences: {
					strategies: [
						{
							id: "bad_2",
							description: "Use a checklist",
							scopeKind: "subjects",
							subjects: [],
							active: true,
							origin: "self",
							usageCount: 0,
							subjectiveRating: "unrated",
							createdAt,
							updatedAt: createdAt,
						},
					],
				},
			}).ok,
			false,
		);
	});

	it("shares only active scope-matching strategies under C03 rules and spoiler-protects them during active problems", () => {
		const now = "2026-12-20T10:00:00.000Z";
		server.savePersonalProfile({
			...server.getPersonalProfile(),
			preferences: {
				strategies: [
					{
						id: "strat_phys",
						description: "Draw a free-body diagram first.",
						scopeKind: "subjects",
						subjects: ["Physics"],
						taskType: "Mechanics",
						active: true,
						origin: "self",
						usageCount: 2,
						subjectiveRating: "helpful",
						createdAt: now,
						updatedAt: now,
					},
					{
						id: "strat_all_active",
						description: "Estimate the magnitude before calculating.",
						scopeKind: "all",
						subjects: [],
						active: true,
						origin: "self",
						usageCount: 1,
						subjectiveRating: "mixed",
						createdAt: now,
						updatedAt: now,
					},
					{
						id: "strat_inactive",
						description: "Paused strategy should never reach tutor.",
						scopeKind: "all",
						subjects: [],
						active: false,
						origin: "self",
						usageCount: 4,
						subjectiveRating: "not_helpful",
						createdAt: now,
						updatedAt: now,
					},
				],
			},
		});
		server.changeTutorContext({ action: "share", enabled: true });

		const physChat = stores.chatStore.createChat("Physics", "practice", { subject: "Physics" });
		const histChat = stores.chatStore.createChat("History", "practice", { subject: "History" });

		const physBrief = server.buildTutorMemoryBriefForChat(physChat) ?? "";
		const histBrief = server.buildTutorMemoryBriefForChat(histChat) ?? "";

		assert.match(physBrief, /Draw a free-body diagram first/);
		assert.match(physBrief, /Estimate the magnitude before calculating/);
		assert.doesNotMatch(physBrief, /Paused strategy should never reach tutor/);

		assert.doesNotMatch(histBrief, /Draw a free-body diagram first/, "Subject-scoped strategy must not leak into History");
		assert.match(histBrief, /Estimate the magnitude before calculating/);

		// Per-strategy exclusion works
		server.changeTutorContext({ action: "exclude", chatId: physChat.id, key: "preferences.strategy.strat_phys", excluded: true });
		assert.doesNotMatch(server.buildTutorMemoryBriefForChat(stores.chatStore.getChat(physChat.id)!) ?? "", /free-body diagram/);

		// Spoiler protection hides strategy text during an active problem
		function tool(name: string, id: string, input: JsonObject) {
			return [
				{ ...fauxAssistantMessage([fauxToolCall(name, input, { id })], { stopReason: "toolUse" }), id: "pose-" + id },
				{
					id: "ack-" + id,
					role: "toolResult" as const,
					toolCallId: id,
					toolName: name,
					timestamp: Date.now(),
					isError: false,
					content: [],
					details: null,
				},
			];
		}
		stores.chatStore.saveMessages(physChat.id, tool("problem", "p_strat", { statement: "Solve", mode: "recall", modelSolution: "1" }));
		assert.doesNotMatch(JSON.stringify(server.sessionTutorContext(physChat.id)), /Estimate the magnitude/);
	});

	it("accepts tutor strategy suggestions into profile strategies and leaves preferences untouched on rejection", () => {
		server.changeTutorContext({ action: "manualOnly", enabled: false });
		const baselineProfile = server.savePersonalProfile({
			...server.getPersonalProfile(),
			preferences: { freeformNotes: "Existing note" },
		});

		applyCuratorDiff({
			summary: "E06 test",
			watchpointUpserts: [],
			watchpointResolutions: [],
			observationUpserts: [
				{
					kind: "effective_scaffold",
					scope: "subject",
					subject: "Mathematics",
					statement: "Sketch a quick unit-circle diagram before computing trig values.",
					competencyIds: [],
					evidenceIds: ["ev_1", "ev_2"],
					falsificationCondition: "Reconsider if sketching does not reduce quadrant sign errors.",
				},
				{
					kind: "observed_pattern",
					scope: "general",
					statement: "Sign slips recur across algebra and kinematics.",
					competencyIds: [],
					evidenceIds: ["ev_1", "ev_3"],
					falsificationCondition: "Reconsider after two clean multi-step sign solutions.",
				},
			],
		});

		const proposals = server.profileOverview().proposals;
		assert.equal(proposals.length, 2);
		const scaffold = proposals.find((p) => p.scaffold)!;
		const pattern = proposals.find((p) => !p.scaffold)!;
		assert.deepEqual(scaffold.evidenceIds, ["ev_1", "ev_2"]);
		assert.equal(pattern.kind, "observed_pattern");

		// Reject pattern -> preferences and strategies stay untouched
		server.changeTutorContext({ action: "reject", id: pattern.id, at: pattern.at });
		assert.deepEqual(server.getPersonalProfile().preferences, baselineProfile.preferences);

		// Accept scaffold as a learning strategy -> stored in preferences.strategies with origin="tutor"
		server.changeTutorContext({
			action: "accept",
			id: scaffold.id,
			at: scaffold.at,
			target: "strategy",
			value: "Sketch a quick unit-circle diagram first.",
			scopeKind: "subjects",
			subjects: ["Mathematics"],
			taskType: "Trigonometry",
			baseline: server.getPersonalProfile().updatedAt,
		});

		const afterAccept = server.getPersonalProfile();
		assert.equal(afterAccept.preferences.freeformNotes, "Existing note", "Accepting as strategy must not overwrite freeformNotes");
		assert.equal(afterAccept.preferences.strategies?.length, 1);
		assert.equal(afterAccept.preferences.strategies![0]!.origin, "tutor");
		assert.equal(afterAccept.preferences.strategies![0]!.sourceObservationId, scaffold.id);
		assert.deepEqual(afterAccept.preferences.strategies![0]!.subjects, ["Mathematics"]);
		assert.equal(afterAccept.preferences.strategies![0]!.usageCount, 0);
		assert.equal(afterAccept.preferences.strategies![0]!.subjectiveRating, "unrated");
	});

	it("separates observed development from subjective rating and never presents improvement as proven causation", () => {
		const strategy: import("../src/core/index.ts").PersonalLearningStrategy = {
			id: "strat_units",
			description: "Write physical units on every intermediate line.",
			scopeKind: "subjects",
			subjects: ["Physics"],
			active: true,
			origin: "self",
			usageCount: 2,
			subjectiveRating: "mixed",
			subjectiveNote: "Takes longer, not sure yet.",
			createdAt: "2026-12-15T00:00:00.000Z",
			updatedAt: "2026-12-18T00:00:00.000Z",
		};

		const evidence = [
			makeEvidence({
				id: "ev_before_1",
				at: "2026-12-10T10:00:00.000Z",
				subject: "Physics",
				topic: "Forces",
				original: { outcome: "incorrect", rung: "R0", missClass: "execution", verdict: "Unit slip", gradingMethod: "ai_assessment" },
			}),
			makeEvidence({
				id: "ev_since_1",
				at: "2026-12-16T10:00:00.000Z",
				subject: "Physics",
				topic: "Work & Energy",
				original: { outcome: "solved", rung: "R0", missClass: null, verdict: "Solved cleanly", gradingMethod: "ai_assessment" },
			}),
			makeEvidence({
				id: "ev_since_assisted",
				at: "2026-12-17T10:00:00.000Z",
				subject: "Physics",
				topic: "Momentum",
				original: { outcome: "solved_with_hints", rung: "R2", missClass: null, verdict: "Needed hint", gradingMethod: "ai_assessment" },
			}),
			makeEvidence({
				id: "ev_other_subject",
				at: "2026-12-17T11:00:00.000Z",
				subject: "History",
				topic: "Rome",
				original: { outcome: "solved", rung: "R0", missClass: null, verdict: "Solved", gradingMethod: "ai_assessment" },
			}),
		];

		const trend = core.computeStrategyObservedTrend(strategy, evidence);
		assert.equal(trend.comparableBefore, 1);
		assert.equal(trend.independentSolvedBefore, 0);
		assert.equal(trend.comparableSince, 2);
		assert.equal(trend.independentSolvedSince, 1, "Hinted solve must not count as independent solve");
		assert.match(trend.disclaimer, /does not prove|not proof/i);
		assert.doesNotMatch(trend.summary, /caused by|proven effective/i);
	});

	it("preserves strategies and error pattern decisions across V2 backup export and restore", async () => {
		const now = "2026-12-20T10:00:00.000Z";
		server.savePersonalProfile({
			...server.getPersonalProfile(),
			preferences: {
				strategies: [
					{
						id: "strat_backup",
						description: "Verify boundary values first.",
						scopeKind: "all",
						subjects: [],
						active: true,
						origin: "self",
						usageCount: 5,
						lastUsedAt: now,
						subjectiveRating: "helpful",
						createdAt: now,
						updatedAt: now,
					},
				],
			},
		});
		server.saveErrorPatternDecision({
			causeKey: "sign flip",
			status: "confirmed",
			label: "Recurring sign flips",
		});

		const backup = await server.createBackupSnapshotV2Async({ dataDir, reason: "manual", includeLibrary: false });
		assert.ok(backup.id);

		// Wipe profile & change pattern decision, then merge-restore backup
		server.clearPersonalProfile("all");
		assert.equal(server.getPersonalProfile().preferences.strategies, undefined);

		const restored = await server.restoreBackupSnapshotV2Async({ id: backup.id, dataDir, mode: "merge" });
		assert.equal(restored.dryRun, false);
		assert.equal(server.getPersonalProfile().preferences.strategies?.[0]?.id, "strat_backup");
		assert.equal(server.getPersonalProfile().preferences.strategies?.[0]?.usageCount, 5);
		assert.ok(server.listErrorPatternDecisions().some((d) => d.causeKey === "sign flip" && d.status === "confirmed"));
	});
});
