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

const { closeAllAppDbs, withAppTransaction } = await import("../src/store/sqlite/db.ts");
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

		// Finding 4 counterexamples:
		// (a) ErrorNote linked to excluded evidence must not form a recurring pattern with another calculation error
		const noteLinkedToExcluded: import("../src/core/index.ts").ErrorNote = {
			id: "33333333-3333-4333-8333-333333333333",
			task: "Lens equation",
			evidenceId: "ev_excl_method",
			updatedAt: "2026-12-12T12:00:00.000Z",
			causes: ["Method"],
			correction: "Check sign convention",
			files: [],
		};
		const withExcludedNote = core.detectRecurringErrorPatterns(
			[noteLinkedToExcluded],
			[evExcluded, evSingleMethod],
			[],
		);
		assert.equal(
			withExcludedNote.find((p) => p.causeKey === "method"),
			undefined,
			"An error note linked to excluded evidence must not create a recurring pattern",
		);

		// (b) Evidence overridden/re-evaluated to solved with a leftover missClass must not form a recurring pattern
		const evSolvedWithStaleMiss = makeEvidence({
			id: "ev_solved_stale_miss",
			at: "2026-12-14T10:00:00.000Z",
			subject: "Physics",
			topic: "Optics",
			promptSummary: "Re-evaluated solved task",
			original: { outcome: "incorrect", rung: "R0", missClass: "discrimination", verdict: "Initial wrong", gradingMethod: "ai_assessment" },
			adjustments: [
				{
					id: "adj_solved",
					at: "2026-12-14T11:00:00.000Z",
					action: "override",
					reasonCategory: "unfair_grading",
					actor: "learner",
					isManualOverride: true,
					newAssessment: { outcome: "solved", rung: "R0", missClass: "discrimination", verdict: "Actually correct", gradingMethod: "manual" },
				},
			],
		});
		const withSolvedStale = core.detectRecurringErrorPatterns([], [evSingleMethod, evSolvedWithStaleMiss], []);
		assert.equal(
			withSolvedStale.find((p) => p.causeKey === "method"),
			undefined,
			"A solved entry with a leftover missClass must not create a recurring pattern",
		);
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
		stores.learnerStore.saveObservations([]);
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

		// Spoiler protection hides strategy description, taskType AND key during an active problem (Findings 2 + P1 key leak)
		const stratWithSpoilerTaskType = server.getPersonalProfile();
		server.savePersonalProfile({
			...stratWithSpoilerTaskType,
			preferences: {
				...stratWithSpoilerTaskType.preferences,
				strategies: [
					...(stratWithSpoilerTaskType.preferences.strategies ?? []),
					{
						id: "strat_use_substitution",
						description: "Check inner derivative first.",
						scopeKind: "all",
						subjects: [],
						taskType: "Use substitution",
						active: true,
						origin: "self",
						usageCount: 0,
						subjectiveRating: "unrated",
						createdAt: now,
						updatedAt: now,
					},
					{
						description: "Use substitution right away",
						scopeKind: "all",
						subjects: [],
						active: true,
						origin: "self",
						usageCount: 0,
						subjectiveRating: "unrated",
						createdAt: now,
						updatedAt: now,
					},
				],
			},
		} as unknown);
		const savedAfterOpaque = server.getPersonalProfile().preferences.strategies ?? [];
		const autoGenStrat = savedAfterOpaque.find((s) => s.description === "Use substitution right away");
		assert.ok(autoGenStrat, "Auto-generated strategy should be saved");
		assert.doesNotMatch(autoGenStrat.id, /substitution/i, "Auto-generated strategy ID must be opaque and never embed description words");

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
		const shieldedJson = JSON.stringify(server.sessionTutorContext(physChat.id));
		assert.doesNotMatch(shieldedJson, /Estimate the magnitude/);
		assert.doesNotMatch(shieldedJson, /Use substitution/i, "Spoiler protection must redact strategy taskType as well as description");
		assert.doesNotMatch(shieldedJson, /use_substitution|substitution/i, "Spoiler protection must never leak descriptive strategy IDs in keys");
	});

	it("preserves strategy expiry across pause, save, and reactivate (Finding 1) and rejects empty subject-scoped tutor strategies (Finding 3)", () => {
		server.changeTutorContext({ action: "manualOnly", enabled: false });
		server.changeTutorContext({ action: "share", enabled: true });

		applyCuratorDiff({
			summary: "Expiry and scope check",
			watchpointUpserts: [],
			watchpointResolutions: [],
			observationUpserts: [
				{
					kind: "effective_scaffold",
					scope: "subject",
					subject: "Physics",
					statement: "Label force vectors first.",
					competencyIds: [],
					evidenceIds: ["ev_exp_1"],
					falsificationCondition: "Reconsider after two clean force problems.",
				},
				{
					kind: "effective_scaffold",
					scope: "subject",
					subject: "Physics",
					statement: "Check signs on acceleration.",
					competencyIds: [],
					evidenceIds: ["ev_exp_2"],
					falsificationCondition: "Reconsider after two clean kinematics problems.",
				},
			],
		});

		const proposals = server.profileOverview().proposals;
		const [firstProp, secondProp] = proposals;
		assert.ok(firstProp && secondProp);

		// Finding 3 + re-review P2: scopeKind="subjects" OR omitted scopeKind with invalid/empty subjects must be rejected (never widened to "all")
		for (const payload of [
			{ scopeKind: "subjects", subjects: [] },
			{ scopeKind: "subjects", subjects: [",,,"] },
			{ scopeKind: "subjects", subjects: [" , - , "] },
			{ subjects: [",,,"] },
			{ subjects: [] },
		]) {
			assert.throws(
				() =>
					server.changeTutorContext({
						action: "accept",
						id: firstProp.id,
						at: firstProp.at,
						target: "strategy",
						value: firstProp.value,
						...payload,
						baseline: server.getPersonalProfile().updatedAt,
					}),
				/subject/i,
			);
		}
		assert.equal(
			core.parsePersonalProfileBody({
				preferences: {
					strategies: [
						{
							id: "strat_comma_bad",
							description: "Check units",
							scopeKind: "subjects",
							subjects: [",,,"],
							active: true,
							origin: "self",
							usageCount: 0,
							subjectiveRating: "unrated",
							createdAt: "2026-12-15T00:00:00.000Z",
							updatedAt: "2026-12-15T00:00:00.000Z",
						},
					],
				},
			}).ok,
			false,
			"parsePersonalProfileBody must reject punctuation/comma-only subject entries",
		);
		const sanitizedInvalidScope = core.sanitizePersonalProfile({
			preferences: {
				strategies: [
					{
						id: "strat_corrupt_scope",
						description: "Physics only strategy",
						scopeKind: "subjects",
						subjects: [",,,"],
						active: true,
						origin: "self",
						usageCount: 0,
						subjectiveRating: "unrated",
						createdAt: "2026-12-15T00:00:00.000Z",
						updatedAt: "2026-12-15T00:00:00.000Z",
					},
				],
			},
		});
		assert.equal(
			sanitizedInvalidScope.preferences.strategies,
			undefined,
			"sanitizePersonalProfile must drop subject-scoped strategies with no valid subjects rather than widening to 'all'",
		);
		assert.equal(server.getPersonalProfile().preferences.strategies, undefined, "Rejected empty/comma-only subject accept must not save strategy");

		// Finding 1: accept with expiry, expire it, pause -> save -> reactivate -> expiry must remain intact!
		const futureUntil = new Date(Date.now() + 60_000).toISOString();
		server.changeTutorContext({
			action: "accept",
			id: secondProp.id,
			at: secondProp.at,
			target: "strategy",
			value: secondProp.value,
			scopeKind: "subjects",
			subjects: ["Physics"],
			until: futureUntil,
			baseline: server.getPersonalProfile().updatedAt,
		});
		const saved = server.getPersonalProfile();
		const strat = saved.preferences.strategies![0]!;
		const expiryKey = `preferences.strategy.${strat.id}`;
		assert.equal(server.profileOverview().rules.expiry[expiryKey], futureUntil);

		// Backdate expiry into the past so it is expired
		const pastExpiry = "2020-01-01T00:00:00.000Z";
		withAppTransaction((db) => {
			const row = db.prepare("SELECT payload_json FROM kv_state WHERE key = 'profile_rules'").get() as { payload_json: string };
			const rules = JSON.parse(row.payload_json) as { expiry: Record<string, string> };
			rules.expiry[expiryKey] = pastExpiry;
			db.prepare("UPDATE kv_state SET payload_json = ? WHERE key = 'profile_rules'").run(JSON.stringify(rules));
		});

		const physChat = stores.chatStore.createChat("Physics Expiry", "practice", { subject: "Physics" });
		assert.doesNotMatch(server.buildTutorMemoryBriefForChat(physChat) ?? "", /Check signs on acceleration/);

		// Pause strategy and save
		server.savePersonalProfile({
			...server.getPersonalProfile(),
			preferences: {
				...server.getPersonalProfile().preferences,
				strategies: [{ ...strat, active: false }],
			},
		});
		assert.equal(server.profileOverview().rules.expiry[expiryKey], pastExpiry, "Pausing must not delete the expiry rule");

		// Reactivate strategy and save -> must STILL be expired and NOT shared!
		server.savePersonalProfile({
			...server.getPersonalProfile(),
			preferences: {
				...server.getPersonalProfile().preferences,
				strategies: [{ ...strat, active: true }],
			},
		});
		assert.equal(server.profileOverview().rules.expiry[expiryKey], pastExpiry, "Reactivating must preserve the expiry rule");
		assert.doesNotMatch(
			server.buildTutorMemoryBriefForChat(physChat) ?? "",
			/Check signs on acceleration/,
			"Expired strategy must remain unshared after pause and reactivate",
		);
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

		// Finding 5: rung: null does NOT count as independent R0 solve; taskType scopes out unrelated topics;
		// unrelated subject-level tutor observations are NOT attached.
		const factoringStrategy: import("../src/core/index.ts").PersonalLearningStrategy = {
			id: "strat_factoring",
			description: "Look for common factors first.",
			scopeKind: "subjects",
			subjects: ["Mathematics"],
			taskType: "Factoring",
			active: true,
			origin: "self",
			usageCount: 1,
			subjectiveRating: "unrated",
			createdAt: "2026-12-15T00:00:00.000Z",
			updatedAt: "2026-12-15T00:00:00.000Z",
		};
		const geometryNullRung = makeEvidence({
			id: "ev_geom_null",
			at: "2026-12-18T10:00:00.000Z",
			subject: "Mathematics",
			topic: "Geometry",
			promptSummary: "Find the area of a right triangle",
			original: { outcome: "solved", rung: null, missClass: null, verdict: "Solved", gradingMethod: "ai_assessment" },
		});
		const factoringNullRung = makeEvidence({
			id: "ev_fact_null",
			at: "2026-12-19T10:00:00.000Z",
			subject: "Mathematics",
			topic: "Factoring",
			promptSummary: "Factor x^2 - 9",
			original: { outcome: "solved", rung: null, missClass: null, verdict: "Solved", gradingMethod: "ai_assessment" },
		});
		const unrelatedObs: import("../src/core/index.ts").StrategyObservationSummary[] = [
			{
				id: "obs_unrelated_math",
				kind: "effective_scaffold",
				scope: "subject",
				subject: "Mathematics",
				statement: "Draw coordinate axes for geometry proofs.",
				status: "confirmed",
			},
		];
		const strictTrend = core.computeStrategyObservedTrend(
			factoringStrategy,
			[geometryNullRung, factoringNullRung],
			unrelatedObs,
		);
		assert.equal(strictTrend.comparableSince, 1, "Unrelated Geometry task must not count for a Factoring strategy");
		assert.equal(strictTrend.independentSolvedSince, 0, "rung: null must not count as verified independent R0 solve");
		assert.equal(strictTrend.tutorObservation, undefined, "Unrelated same-subject observation must not attach to strategy");

		// Re-review P2: taskType "Factoring practice" must NOT match a Geometry task solely via sourceKind="practice"
		const factoringPracticeStrategy: import("../src/core/index.ts").PersonalLearningStrategy = {
			...factoringStrategy,
			taskType: "Factoring practice",
		};
		const geometryR0 = makeEvidence({
			id: "ev_geom_r0",
			at: "2026-12-18T10:00:00.000Z",
			subject: "Mathematics",
			topic: "Geometry",
			sourceKind: "practice",
			promptSummary: "Find the area of a right triangle",
			original: { outcome: "solved", rung: "R0", missClass: null, verdict: "Solved", gradingMethod: "ai_assessment" },
		});
		const geomOnlyTrend = core.computeStrategyObservedTrend(factoringPracticeStrategy, [geometryR0]);
		assert.equal(geomOnlyTrend.comparableSince, 0, "Geometry practice task must NOT match 'Factoring practice'");
		assert.equal(geomOnlyTrend.independentSolvedSince, 0);

		// Whole-word matching: "Factoring practice" must NOT match substring "Refactoring"
		const allScopeFactoring: import("../src/core/index.ts").PersonalLearningStrategy = {
			...factoringPracticeStrategy,
			scopeKind: "all",
			subjects: [],
		};
		const refactoringTask = makeEvidence({
			id: "ev_refactoring_r0",
			at: "2026-12-19T10:00:00.000Z",
			subject: "Computer Science",
			topic: "Refactoring",
			sourceKind: "practice",
			promptSummary: "Clean up duplicated helper methods",
			original: { outcome: "solved", rung: "R0", missClass: null, verdict: "Solved", gradingMethod: "ai_assessment" },
		});
		const refactoringTrend = core.computeStrategyObservedTrend(allScopeFactoring, [refactoringTask]);
		assert.equal(refactoringTrend.comparableSince, 0, "Substring 'Refactoring' must NOT match whole-word token 'Factoring'");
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

		// Wipe profile AND delete error_pattern:* rows before merge-restore to genuinely prove pattern recovery
		server.clearPersonalProfile("all");
		withAppTransaction((db) => {
			db.prepare("DELETE FROM kv_state WHERE key >= 'error_pattern:' AND key < 'error_pattern;'").run();
		});
		assert.equal(server.getPersonalProfile().preferences.strategies, undefined);
		assert.equal(server.listErrorPatternDecisions().length, 0);

		const restored = await server.restoreBackupSnapshotV2Async({ id: backup.id, dataDir, mode: "merge" });
		assert.equal(restored.dryRun, false);
		assert.equal(server.getPersonalProfile().preferences.strategies?.[0]?.id, "strat_backup");
		assert.equal(server.getPersonalProfile().preferences.strategies?.[0]?.usageCount, 5);
		assert.ok(server.listErrorPatternDecisions().some((d) => d.causeKey === "sign flip" && d.status === "confirmed"));
	});
});
