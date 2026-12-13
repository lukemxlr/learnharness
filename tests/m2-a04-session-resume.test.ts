import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-m2-a04-"));
process.env.LH_DATA_DIR = tempDir;
process.env.LH_AUTH_FILE = path.join(tempDir, "auth.json");

const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { closeAllAppDbs, getAppDb } = await import("../src/store/sqlite/db.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
bootstrapProfileStorage(tempDir);

const {
	buildRecommendationsByBudget,
	newGraphContextMessage,
	newUserMessage,
	syncGoalLibraryAccess,
} = await import("../src/core/index.ts");
const {
	createGoal,
	deleteChatSession,
	deleteGoal,
	getGoalWithReadiness,
	getLearnerMemorySnapshot,
	launchGoalSession,
	listGoalsWithReadiness,
	stores,
	syncChatLibraryAccessWithGoal,
	updateGoal,
	uploadToLibrary,
} = await import("../src/server/index.ts");
const { GET: getChatsRoute } = await import("../app/api/chats/route.ts");
const { GET: getChatRoute, PATCH: patchChatRoute } = await import("../app/api/chats/[id]/route.ts");
const { POST: postGoalSessionRoute } = await import("../app/api/goals/[id]/sessions/route.ts");

after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	fs.rmSync(tempDir, { recursive: true, force: true });
});

describe("M2 / A04: E2-A lesson resume, fresh start, permission sync, and isolation", () => {
	it("auto-resumes the same lesson across Study Plan, Dashboard, Memory, and Exam Results even when openingPrompt is passed, while fresh:true and independent checks start fresh", async () => {
		const upload = await uploadToLibrary({
			files: [
				{ relativePath: "notes-a.md", bytes: Buffer.from("# Nachweisreaktionen\nFehling und Tollens\n", "utf8") },
				{ relativePath: "notes-b.md", bytes: Buffer.from("# Redox\nOxidationszahlen\n", "utf8") },
			],
			folderPath: "Study Plans/Chemie Klausur",
			conflictPolicy: "preserve",
			dataDir: tempDir,
		});
		const fileA = upload.added.find((e) => e.name === "notes-a.md")!;
		const fileB = upload.added.find((e) => e.name === "notes-b.md")!;

		const goal = createGoal({
			kind: "exam",
			title: "Chemie Klausur",
			subject: "Chemie",
			topics: ["Nachweisreaktionen", "Redoxgleichungen"],
		});
		const updatedGoal = updateGoal(goal.id, {
			libraryRefs: [
				{ id: fileA.id, kind: "file", labelSnapshot: fileA.relPath },
				{ id: fileB.id, kind: "file", labelSnapshot: fileB.relPath },
			],
		})!;
		const node1 = updatedGoal.nodes[0]!;

		// 1. Initial launch from Study Plan (teach)
		const first = launchGoalSession(updatedGoal.id, { nodeId: node1.id, mode: "teach" });
		assert.equal(first.resumed, undefined);
		assert.ok(first.openingPrompt.length > 0);
		// Add a real learner message so the lesson has history
		const chat1 = stores.chatStore.getChat(first.chatId)!;
		stores.chatStore.saveMessages(chat1.id, [
			...chat1.messages,
			newUserMessage("Erkläre mir die Fehling-Probe."),
		]);

		// 2. Re-open via HTTP route with an explicit openingPrompt (Dashboard / Memory / ExamResults style) -> MUST auto-resume (E2-A)
		const resumeRes = await postGoalSessionRoute(
			new Request(`http://localhost/api/goals/${updatedGoal.id}/sessions`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					nodeId: node1.id,
					mode: "teach",
					openingPrompt: "Custom opening prompt from Dashboard must NOT force a new lesson",
				}),
			}),
			{ params: Promise.resolve({ id: updatedGoal.id }) },
		);
		assert.equal(resumeRes.status, 200);
		const resumedPayload = (await resumeRes.json()) as { chatId: string; resumed?: boolean; openingPrompt: string };
		assert.equal(resumedPayload.chatId, first.chatId);
		assert.equal(resumedPayload.resumed, true);
		assert.equal(resumedPayload.openingPrompt, "");

		// Verify all views see resumable status from the same single source of truth
		const goalWithReadiness = getGoalWithReadiness(updatedGoal.id)!;
		assert.ok(goalWithReadiness.resumableTopicIds?.includes(node1.id));
		const allGoals = listGoalsWithReadiness();
		const listed = allGoals.find((g) => g.goal.id === updatedGoal.id)!;
		assert.ok(listed.resumableTopicIds?.includes(node1.id));

		const memory = getLearnerMemorySnapshot();
		const compId = node1.competencyIds[0]!;
		const links = memory.goalLinksByCompetencyId?.[compId] ?? [];
		assert.equal(links.length, 1);
		assert.equal(links[0]!.goalId, updatedGoal.id);
		assert.equal(links[0]!.nodeId, node1.id);
		assert.equal(links[0]!.canResume, true);

		const recs = buildRecommendationsByBudget({
			competencies: memory.competencies,
			watchpoints: memory.watchpoints,
			goals: allGoals,
			flashcards: { available: false, enabled: false, totalCards: 0, dueNow: 0, overdueCount: 0, decks: [] },
		});
		const roadmapRec = recs["25"].find((r) => r.goalId === updatedGoal.id && r.roadmapNodeId === node1.id);
		assert.ok(roadmapRec, "Dashboard should recommend the active study plan topic");
		assert.equal(roadmapRec.resumable, true);

		// 3. Negative counter-case: independent checks and practice mode NEVER resume the teaching lesson
		for (const mode of ["practice", "blind_retest", "contrast_drill", "refresh_check"] as const) {
			const launched = launchGoalSession(updatedGoal.id, { nodeId: node1.id, mode });
			assert.notEqual(launched.chatId, first.chatId, `mode=${mode} must start a fresh session without prior solution`);
			assert.equal(launched.resumed, undefined);
			const checkChat = stores.chatStore.getChat(launched.chatId)!;
			assert.equal(checkChat.kind, "practice");
			assert.equal(checkChat.learningContext?.sessionIntent, mode);
			assert.equal(checkChat.messages.length, 0);
		}
		// Switching back to teach still resumes C1 with history intact
		const backToTeach = launchGoalSession(updatedGoal.id, { nodeId: node1.id, mode: "teach" });
		assert.equal(backToTeach.chatId, first.chatId);
		assert.equal(backToTeach.resumed, true);
		assert.equal(stores.chatStore.getChat(first.chatId)!.messages.length, 1);

		// 4. Negative counter-case: explicit `fresh: true` starts a brand-new teaching lesson without losing C1
		const freshRes = await postGoalSessionRoute(
			new Request(`http://localhost/api/goals/${updatedGoal.id}/sessions`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ nodeId: node1.id, mode: "teach", fresh: true }),
			}),
			{ params: Promise.resolve({ id: updatedGoal.id }) },
		);
		assert.equal(freshRes.status, 201);
		const freshPayload = (await freshRes.json()) as { chatId: string; resumed?: boolean };
		assert.notEqual(freshPayload.chatId, first.chatId);
		assert.equal(freshPayload.resumed, undefined);
		const freshGoal = stores.goalsStore.getGoal(updatedGoal.id)!;
		assert.ok(freshGoal.linkedSessionIds.includes(first.chatId), "Original lesson history must remain linked");
		assert.ok(freshGoal.linkedSessionIds.includes(freshPayload.chatId));
	});

	it("syncs added/revoked materials and scope edits across restart without ever widening explicit learner restrictions", async () => {
		const upload = await uploadToLibrary({
			files: [
				{ relativePath: "a.md", bytes: Buffer.from("File A", "utf8") },
				{ relativePath: "b.md", bytes: Buffer.from("File B", "utf8") },
				{ relativePath: "c.md", bytes: Buffer.from("File C", "utf8") },
				{ relativePath: "d.md", bytes: Buffer.from("File D", "utf8") },
			],
			folderPath: "Study Plans/Physik",
			conflictPolicy: "preserve",
			dataDir: tempDir,
		});
		const fileA = upload.added.find((e) => e.name === "a.md")!;
		const fileB = upload.added.find((e) => e.name === "b.md")!;
		const fileC = upload.added.find((e) => e.name === "c.md")!;
		const fileD = upload.added.find((e) => e.name === "d.md")!;

		const goal = createGoal({
			kind: "exam",
			title: "Physik Mechanik",
			subject: "Physik",
			topics: ["Kinematik"],
		});
		updateGoal(goal.id, {
			libraryRefs: [
				{ id: fileA.id, kind: "file", labelSnapshot: fileA.relPath },
				{ id: fileB.id, kind: "file", labelSnapshot: fileB.relPath },
			],
		});
		const node = stores.goalsStore.getGoal(goal.id)!.nodes[0]!;

		const launched = launchGoalSession(goal.id, { nodeId: node.id, mode: "teach" });
		stores.chatStore.saveMessages(launched.chatId, [newUserMessage("Start Kinematik")]);
		assert.deepEqual(stores.chatStore.getChat(launched.chatId)?.settings?.libraryAccess?.allowedIds, [fileA.id, fileB.id]);

		// Add C, revoke B, rename topic, update excludedTopics, then simulate restart
		updateGoal(goal.id, {
			libraryRefs: [
				{ id: fileA.id, kind: "file", labelSnapshot: fileA.relPath },
				{ id: fileC.id, kind: "file", labelSnapshot: fileC.relPath },
			],
			nodes: [{ ...node, title: "Kinematik & Dynamik" }],
			scopeContract: {
				...goal.scopeContract,
				excludedTopics: ["Relativitätstheorie"],
			},
		});
		closeAllAppDbs();
		releaseAllProfileLocks();
		bootstrapProfileStorage(tempDir);

		const resumed = launchGoalSession(goal.id, { nodeId: node.id, mode: "teach" });
		assert.equal(resumed.chatId, launched.chatId);
		assert.equal(resumed.resumed, true);
		const afterResume = stores.chatStore.getChat(launched.chatId)!;
		assert.deepEqual(afterResume.settings?.libraryAccess?.allowedIds, [fileA.id, fileC.id]);
		assert.equal(afterResume.learningContext?.topic, "Kinematik & Dynamik");

		// Negative counter-case 1: Learner manually narrows session to ONLY [fileA] via PATCH -> adding fileD must NOT widen, revoking fileA MUST revoke!
		const patchNarrow = await patchChatRoute(
			new Request(`http://localhost/api/chats/${launched.chatId}`, {
				method: "PATCH",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ libraryAccess: { mode: "selected", allowedIds: [fileA.id] } }),
			}),
			{ params: Promise.resolve({ id: launched.chatId }) },
		);
		assert.equal(patchNarrow.status, 200);
		assert.equal(stores.chatStore.getChat(launched.chatId)?.settings?.goalLibrarySync?.userRestricted, true);

		// Goal now has [fileC, fileD] (fileA revoked, fileD added)
		updateGoal(goal.id, {
			libraryRefs: [
				{ id: fileC.id, kind: "file", labelSnapshot: fileC.relPath },
				{ id: fileD.id, kind: "file", labelSnapshot: fileD.relPath },
			],
		});
		const syncedNarrow = syncChatLibraryAccessWithGoal(stores.chatStore.getChat(launched.chatId)!);
		assert.equal(syncedNarrow?.mode, "selected");
		assert.deepEqual(syncedNarrow?.allowedIds, [], "Revoked fileA must be removed; neither excluded fileC nor new fileD may widen a user-restricted session");

		// Negative counter-case 2: Learner sets Library access to mode="off" -> resume must NEVER re-enable!
		const patchOff = await patchChatRoute(
			new Request(`http://localhost/api/chats/${launched.chatId}`, {
				method: "PATCH",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ libraryAccess: { mode: "off", allowedIds: [] } }),
			}),
			{ params: Promise.resolve({ id: launched.chatId }) },
		);
		assert.equal(patchOff.status, 200);
		launchGoalSession(goal.id, { nodeId: node.id, mode: "teach" });
		assert.equal(stores.chatStore.getChat(launched.chatId)?.settings?.libraryAccess?.mode, "off");

		// Pure contract sanity check on syncGoalLibraryAccess
		const pureRes = syncGoalLibraryAccess(
			{ mode: "selected", allowedIds: [fileA.id] },
			{ syncedIds: [fileA.id, fileB.id], userRestricted: true },
			[fileA.id, fileB.id, fileC.id],
		);
		assert.deepEqual(pureRes.libraryAccess, { mode: "selected", allowedIds: [fileA.id] });

		// Accepted NO-GO semantics: legacy grants without a synced baseline are ambiguous.
		// Only current goal grants stay effective; the rest is parked until re-granted.
		const legacySync = syncGoalLibraryAccess(
			{ mode: "selected", allowedIds: [fileA.id, fileD.id] },
			undefined,
			[fileA.id, fileB.id],
		);
		assert.deepEqual(legacySync.libraryAccess, { mode: "selected", allowedIds: [fileA.id, fileB.id] });
		assert.deepEqual(legacySync.goalLibrarySync.ambiguousIds, [fileD.id]);
		const legacyResync = syncGoalLibraryAccess(legacySync.libraryAccess, legacySync.goalLibrarySync, [fileA.id, fileB.id]);
		assert.deepEqual(legacyResync.libraryAccess.allowedIds, [fileA.id, fileB.id]);
		assert.deepEqual(legacyResync.goalLibrarySync.ambiguousIds, [fileD.id], "Ambiguous grant must stay parked (neither silently dropped nor re-enabled)");

		// Known manual extra (baseline known, id never in baseline) stays effective.
		const knownManual = syncGoalLibraryAccess(
			{ mode: "selected", allowedIds: [fileA.id, fileD.id] },
			{ syncedIds: [fileA.id] },
			[fileA.id, fileB.id],
		);
		assert.deepEqual(knownManual.libraryAccess.allowedIds, [fileA.id, fileB.id, fileD.id]);
		assert.equal(knownManual.goalLibrarySync.ambiguousIds, undefined);

		// userRestricted without baseline: never widen the current selection; outside-goal ids park.
		const restrictedLegacy = syncGoalLibraryAccess(
			{ mode: "selected", allowedIds: [fileA.id, fileD.id] },
			{ syncedIds: undefined as unknown as string[], userRestricted: true },
			[fileA.id, fileB.id],
		);
		assert.deepEqual(restrictedLegacy.libraryAccess.allowedIds, [fileA.id]);
		assert.deepEqual(restrictedLegacy.goalLibrarySync.ambiguousIds, [fileD.id]);
		assert.equal(restrictedLegacy.goalLibrarySync.userRestricted, true);

		// Review P3: GET projection synthesizes goal libraryAccess even when the legacy record has no settings
		const legacyChat = stores.chatStore.createChat("Legacy M2 Lesson", undefined, { goalId: goal.id, roadmapNodeId: node.id, sessionIntent: "teach" }, true);
		const legacyGet = await getChatRoute(new Request(`http://localhost/api/chats/${legacyChat.id}`), { params: Promise.resolve({ id: legacyChat.id }) });
		assert.equal(legacyGet.status, 200);
		const legacyBody = (await legacyGet.json()) as { settings?: { libraryAccess?: { mode: string; allowedIds: string[] } } };
		assert.deepEqual(legacyBody.settings?.libraryAccess, { mode: "selected", allowedIds: [fileC.id, fileD.id] });

		// Ambiguous legacy grant: blocked in the GET projection, parked in sync meta,
		// and re-grantable through the existing selection PATCH (becomes a known manual extra).
		const ambiguousChat = stores.chatStore.createChat("Legacy Ambiguous Lesson", undefined, { goalId: goal.id, roadmapNodeId: node.id, sessionIntent: "teach" }, true);
		stores.chatStore.saveSettings(ambiguousChat.id, { libraryAccess: { mode: "selected", allowedIds: [fileC.id, fileA.id] } });
		const ambGet = await getChatRoute(new Request(`http://localhost/api/chats/${ambiguousChat.id}`), { params: Promise.resolve({ id: ambiguousChat.id }) });
		assert.equal(ambGet.status, 200);
		const ambBody = (await ambGet.json()) as { settings?: { libraryAccess?: { mode: string; allowedIds: string[] }; goalLibrarySync?: { ambiguousIds?: string[] } } };
		assert.deepEqual(ambBody.settings?.libraryAccess, { mode: "selected", allowedIds: [fileC.id, fileD.id] });
		assert.deepEqual(ambBody.settings?.goalLibrarySync?.ambiguousIds, [fileA.id]);
		const regrantPatch = await patchChatRoute(
			new Request(`http://localhost/api/chats/${ambiguousChat.id}`, {
				method: "PATCH",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ libraryAccess: { mode: "selected", allowedIds: [fileC.id, fileD.id, fileA.id] } }),
			}),
			{ params: Promise.resolve({ id: ambiguousChat.id }) },
		);
		assert.equal(regrantPatch.status, 200);
		const afterRegrant = syncChatLibraryAccessWithGoal(stores.chatStore.getChat(ambiguousChat.id)!);
		assert.deepEqual(afterRegrant?.allowedIds, [fileC.id, fileD.id, fileA.id]);
		assert.equal(stores.chatStore.getChat(ambiguousChat.id)?.settings?.goalLibrarySync?.ambiguousIds, undefined);

		// Seeding: changing plan refs first secures the previous refs as baseline on
		// legacy sessions, so revocations apply and manual extras stay known.
		const seededManualChat = stores.chatStore.createChat("Legacy Manual Lesson", undefined, { goalId: goal.id, roadmapNodeId: node.id, sessionIntent: "teach" }, true);
		stores.chatStore.saveSettings(seededManualChat.id, { libraryAccess: { mode: "selected", allowedIds: [fileC.id, fileB.id] } });
		const seededRevokedChat = stores.chatStore.createChat("Legacy Revoked Lesson", undefined, { goalId: goal.id, roadmapNodeId: node.id, sessionIntent: "teach" }, true);
		stores.chatStore.saveSettings(seededRevokedChat.id, { libraryAccess: { mode: "selected", allowedIds: [fileC.id, fileD.id] } });
		updateGoal(goal.id, { libraryRefs: [{ id: fileC.id, kind: "file", labelSnapshot: fileC.relPath }] });
		assert.deepEqual(stores.chatStore.getChat(seededManualChat.id)?.settings?.goalLibrarySync?.syncedIds, [fileC.id, fileD.id]);
		// Seeding must not invent provenance: fileB was allowed but never in the previous
		// goal refs, so it is ambiguous (manual pin or pre-baseline revocation) and parks.
		assert.deepEqual(stores.chatStore.getChat(seededManualChat.id)?.settings?.libraryAccess?.allowedIds, [fileC.id]);
		assert.deepEqual(stores.chatStore.getChat(seededManualChat.id)?.settings?.goalLibrarySync?.ambiguousIds, [fileB.id]);
		const manualSynced = syncChatLibraryAccessWithGoal(stores.chatStore.getChat(seededManualChat.id)!);
		assert.deepEqual(manualSynced?.allowedIds, [fileC.id], "Parked grant must not reactivate after the plan change");
		assert.deepEqual(stores.chatStore.getChat(seededManualChat.id)?.settings?.goalLibrarySync?.ambiguousIds, [fileB.id]);
		// Conscious re-grant through the existing selection PATCH makes fileB a known manual extra.
		const seededRegrant = await patchChatRoute(
			new Request(`http://localhost/api/chats/${seededManualChat.id}`, {
				method: "PATCH",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ libraryAccess: { mode: "selected", allowedIds: [fileC.id, fileB.id] } }),
			}),
			{ params: Promise.resolve({ id: seededManualChat.id }) },
		);
		assert.equal(seededRegrant.status, 200);
		const manualRegranted = syncChatLibraryAccessWithGoal(stores.chatStore.getChat(seededManualChat.id)!);
		assert.deepEqual(manualRegranted?.allowedIds, [fileC.id, fileB.id]);
		assert.equal(stores.chatStore.getChat(seededManualChat.id)?.settings?.goalLibrarySync?.ambiguousIds, undefined);
		const revokedSynced = syncChatLibraryAccessWithGoal(stores.chatStore.getChat(seededRevokedChat.id)!);
		assert.deepEqual(revokedSynced?.allowedIds, [fileC.id], "fileD was in the seeded baseline and left the goal -> revoked");

		// Reviewer lifecycle case: GET shows an already-revoked legacy grant as paused
		// (projection only, nothing persisted), then a plan change happens BEFORE the
		// first persisting sync. The parked grant must stay parked through seeding.
		const lifecycleChat = stores.chatStore.createChat("Legacy Lifecycle Lesson", undefined, { goalId: goal.id, roadmapNodeId: node.id, sessionIntent: "teach" }, true);
		stores.chatStore.saveSettings(lifecycleChat.id, { libraryAccess: { mode: "selected", allowedIds: [fileC.id, fileA.id] } });
		const lifecycleGet1 = await getChatRoute(new Request(`http://localhost/api/chats/${lifecycleChat.id}`), { params: Promise.resolve({ id: lifecycleChat.id }) });
		const lifecycleBody1 = (await lifecycleGet1.json()) as { settings?: { libraryAccess?: { allowedIds: string[] }; goalLibrarySync?: { ambiguousIds?: string[] } } };
		assert.deepEqual(lifecycleBody1.settings?.libraryAccess?.allowedIds, [fileC.id]);
		assert.deepEqual(lifecycleBody1.settings?.goalLibrarySync?.ambiguousIds, [fileA.id]);
		assert.deepEqual(stores.chatStore.getChat(lifecycleChat.id)?.settings?.libraryAccess?.allowedIds, [fileC.id, fileA.id], "GET projection must persist nothing");
		updateGoal(goal.id, {
			libraryRefs: [
				{ id: fileC.id, kind: "file", labelSnapshot: fileC.relPath },
				{ id: fileB.id, kind: "file", labelSnapshot: fileB.relPath },
			],
		});
		assert.deepEqual(stores.chatStore.getChat(lifecycleChat.id)?.settings?.libraryAccess?.allowedIds, [fileC.id], "Seeding must park the ambiguous grant, not keep it allowed");
		assert.deepEqual(stores.chatStore.getChat(lifecycleChat.id)?.settings?.goalLibrarySync?.ambiguousIds, [fileA.id]);
		const lifecycleSynced = syncChatLibraryAccessWithGoal(stores.chatStore.getChat(lifecycleChat.id)!);
		assert.deepEqual(lifecycleSynced?.allowedIds, [fileC.id, fileB.id], "Plan addition applies; parked fileA must not reactivate");
		const lifecycleGet2 = await getChatRoute(new Request(`http://localhost/api/chats/${lifecycleChat.id}`), { params: Promise.resolve({ id: lifecycleChat.id }) });
		const lifecycleBody2 = (await lifecycleGet2.json()) as { settings?: { libraryAccess?: { allowedIds: string[] }; goalLibrarySync?: { ambiguousIds?: string[] } } };
		assert.deepEqual(lifecycleBody2.settings?.libraryAccess?.allowedIds, [fileC.id, fileB.id]);
		assert.deepEqual(lifecycleBody2.settings?.goalLibrarySync?.ambiguousIds, [fileA.id]);
	});

	it("keeps separate plans with the same topic isolated, ignores similar-title chats, excludes graph-context sessions, and handles chat/goal deletion cleanly", async () => {
		const goalA = createGoal({
			kind: "exam",
			title: "Analysis 1",
			subject: "Mathematik",
			topics: ["Grenzwerte"],
		});
		const goalB = createGoal({
			kind: "exam",
			title: "Analysis 1 Nachklausur",
			subject: "Mathematik",
			topics: ["Grenzwerte"],
		});
		const nodeA = goalA.nodes[0]!;
		const nodeB = goalB.nodes[0]!;

		const chatA = launchGoalSession(goalA.id, { nodeId: nodeA.id, mode: "teach" });
		stores.chatStore.saveMessages(chatA.chatId, [newUserMessage("Lerne Grenzwerte für Plan A")]);

		// Plan B with same topic title MUST get its own separate session (never resume Plan A)
		const chatB = launchGoalSession(goalB.id, { nodeId: nodeB.id, mode: "teach" });
		assert.notEqual(chatB.chatId, chatA.chatId);
		assert.equal(chatB.resumed, undefined);

		// A free chat whose title contains "Analysis 1" MUST NOT appear in GET /api/chats?goalId=goalA.id
		const lookalikeChat = stores.chatStore.createChat("Analysis 1 freie Frage", undefined, undefined, true);
		const chatsRes = await getChatsRoute(new Request(`http://localhost/api/chats?goalId=${encodeURIComponent(goalA.id)}`));
		assert.equal(chatsRes.status, 200);
		const chatsBody = (await chatsRes.json()) as { chats: Array<{ id: string }> };
		assert.ok(chatsBody.chats.some((c) => c.id === chatA.chatId));
		assert.equal(chatsBody.chats.some((c) => c.id === lookalikeChat.id), false, "Similar-title chat must never leak into goal sessions");
		assert.equal(chatsBody.chats.some((c) => c.id === chatB.chatId), false, "Other goal's chat must never leak into goalA sessions");

		// Negative counter-case: a graph-context session is never treated as a resumable goal topic lesson
		const graphChat = stores.chatStore.createChat("Graph Pick", undefined, {
			goalId: goalA.id,
			roadmapNodeId: nodeA.id,
			sessionIntent: "teach",
		}, true);
		stores.chatStore.saveMessages(graphChat.id, [
			newGraphContextMessage([{ id: "n_1", name: "Limit", statement: "lim f(x) = L" }], []),
			newUserMessage("Explain from graph"),
		]);
		const gFresh = stores.goalsStore.getGoal(goalA.id)!;
		stores.goalsStore.saveGoal({ ...gFresh, linkedSessionIds: [graphChat.id, ...gFresh.linkedSessionIds] });
		const resumeNotGraph = launchGoalSession(goalA.id, { nodeId: nodeA.id, mode: "teach" });
		assert.equal(resumeNotGraph.chatId, chatA.chatId, "Graph-context session must not hijack topic lesson resume");

		// Record real evidence on chatA, then delete chatA -> evidence stays intact, dead link cleared, re-launch starts cleanly
		stores.learnerStore.appendEvidence({
			id: "ev_m2_a04_1",
			dedupeKey: "m2-a04-del-check",
			at: new Date().toISOString(),
			chatId: chatA.chatId,
			goalId: goalA.id,
			roadmapNodeId: nodeA.id,
			subject: "Mathematik",
			topic: "Grenzwerte",
			competencyIds: nodeA.competencyIds,
			sourceKind: "practice",
			promptSummary: "Bestimme den Grenzwert",
			original: { outcome: "solved", rung: "R0", missClass: null, verdict: "Korrekt", gradingMethod: "ai_assessment" },
			adjustments: [],
		});
		const delChat = await deleteChatSession(chatA.chatId, "preserve-graph");
		assert.equal(delChat.ok, true);
		const evAfter = stores.learnerStore.getEvidence("ev_m2_a04_1");
		assert.ok(evAfter, "Evidence must remain intact after chat deletion");
		assert.equal(evAfter.chatId, undefined, "Deleted chatId must be cleared from evidence");
		assert.equal(stores.goalsStore.getGoal(goalA.id)!.linkedSessionIds.includes(chatA.chatId), false);
		const relaunchAfterDelete = launchGoalSession(goalA.id, { nodeId: nodeA.id, mode: "teach" });
		assert.notEqual(relaunchAfterDelete.chatId, chatA.chatId);
		assert.equal(relaunchAfterDelete.resumed, undefined);

		// Delete goalB -> goalB's chat loses dead goalId/roadmapNodeId; goalA remains intact
		assert.equal(deleteGoal(goalB.id), true);
		const orphanChatB = stores.chatStore.getChat(chatB.chatId)!;
		assert.equal(orphanChatB.learningContext?.goalId, undefined);
		assert.equal(orphanChatB.learningContext?.roadmapNodeId, undefined);
		assert.ok(stores.goalsStore.getGoal(goalA.id));

		// NO-GO #3 lifecycle: deleting the goal must persist effective grants BEFORE
		// unlinking, so parked/revoked legacy grants cannot reactivate as free-chat access.
		const delUpload = await uploadToLibrary({
			files: [
				{ relativePath: "del-a.md", bytes: Buffer.from("A") },
				{ relativePath: "del-x.md", bytes: Buffer.from("X") },
			],
			folderPath: "Study Plans/Del Lifecycle",
			conflictPolicy: "preserve",
			dataDir: tempDir,
		});
		const delA = delUpload.added.find((e) => e.name === "del-a.md")!;
		const delX = delUpload.added.find((e) => e.name === "del-x.md")!;
		const delRefA = { id: delA.id, kind: "file" as const, labelSnapshot: delA.relPath };
		const delRefX = { id: delX.id, kind: "file" as const, labelSnapshot: delX.relPath };

		// Legacy case: GET pauses delX (projection only), goal deleted before any persisting sync.
		const delGoalA = createGoal({ kind: "exam", title: "Del Lifecycle A", subject: "Mathematik", topics: ["Grenzwerte"] });
		updateGoal(delGoalA.id, { libraryRefs: [delRefA] });
		const delNodeA = stores.goalsStore.getGoal(delGoalA.id)!.nodes[0]!;
		const legacyDelChat = stores.chatStore.createChat("Legacy Del Lesson", undefined, { goalId: delGoalA.id, roadmapNodeId: delNodeA.id, sessionIntent: "teach" }, true);
		stores.chatStore.saveSettings(legacyDelChat.id, { libraryAccess: { mode: "selected", allowedIds: [delA.id, delX.id] } });
		const delGet1 = await getChatRoute(new Request(`http://localhost/api/chats/${legacyDelChat.id}`), { params: Promise.resolve({ id: legacyDelChat.id }) });
		const delBody1 = (await delGet1.json()) as { settings?: { libraryAccess?: { allowedIds: string[] }; goalLibrarySync?: { ambiguousIds?: string[] } } };
		assert.deepEqual(delBody1.settings?.libraryAccess?.allowedIds, [delA.id]);
		assert.deepEqual(delBody1.settings?.goalLibrarySync?.ambiguousIds, [delX.id]);
		assert.equal(deleteGoal(delGoalA.id), true);
		const orphanLegacy = stores.chatStore.getChat(legacyDelChat.id)!;
		assert.equal(orphanLegacy.learningContext?.goalId, undefined);
		assert.deepEqual(orphanLegacy.settings?.libraryAccess?.allowedIds, [delA.id], "Parked grant must stay excluded after unlink");
		assert.deepEqual(orphanLegacy.settings?.goalLibrarySync?.ambiguousIds, [delX.id]);
		assert.deepEqual(orphanLegacy.settings?.goalLibrarySync?.syncedIds, [delA.id]);
		const delGet2 = await getChatRoute(new Request(`http://localhost/api/chats/${legacyDelChat.id}`), { params: Promise.resolve({ id: legacyDelChat.id }) });
		const delBody2 = (await delGet2.json()) as { settings?: { libraryAccess?: { allowedIds: string[] } } };
		assert.deepEqual(delBody2.settings?.libraryAccess?.allowedIds, [delA.id]);

		// Modern case: baseline-known session, material removed from plan, plan deleted before any sync.
		const delGoalB = createGoal({ kind: "exam", title: "Del Lifecycle B", subject: "Mathematik", topics: ["Grenzwerte"] });
		updateGoal(delGoalB.id, { libraryRefs: [delRefA, delRefX] });
		const delNodeB = stores.goalsStore.getGoal(delGoalB.id)!.nodes[0]!;
		const modernDelChat = launchGoalSession(delGoalB.id, { nodeId: delNodeB.id, mode: "teach" });
		updateGoal(delGoalB.id, { libraryRefs: [delRefA] });
		assert.equal(deleteGoal(delGoalB.id), true);
		const orphanModern = stores.chatStore.getChat(modernDelChat.chatId)!;
		assert.equal(orphanModern.learningContext?.goalId, undefined);
		assert.deepEqual(orphanModern.settings?.libraryAccess?.allowedIds, [delA.id], "Baseline revocation must survive unlink");
		assert.equal(orphanModern.settings?.goalLibrarySync?.ambiguousIds, undefined);

		// NO-GO #4 P1-1 & P1-2: stale SQL column reconciliation must NEVER overwrite
		// settings on rows with corrupt learning_context_json or a different surviving goalId.
		const db = getAppDb(tempDir);
		const delGoalG1 = createGoal({ kind: "exam", title: "Drift G1", subject: "Physik", topics: ["Optik"] });
		updateGoal(delGoalG1.id, { libraryRefs: [delRefA] });
		const delGoalG2 = createGoal({ kind: "exam", title: "Drift G2", subject: "Physik", topics: ["Akustik"] });
		updateGoal(delGoalG2.id, { libraryRefs: [delRefX] });

		// P1-1: corrupt learning_context_json + valid settings_json (mode="off" + model override)
		const corruptChat = stores.chatStore.createChat("Corrupt Ctx Chat", undefined, { goalId: delGoalG1.id }, true);
		stores.chatStore.saveSettings(corruptChat.id, {
			model: { provider: "openai", id: "gpt-4o" },
			libraryAccess: { mode: "off", allowedIds: [] },
		});
		db.prepare("UPDATE chats SET learning_context_json = '{bad json' WHERE id = ?").run(corruptChat.id);

		// P1-2: column goal_id = G1, but valid JSON learningContext.goalId = G2 with G2's material + personal extra
		const crossGoalChat = stores.chatStore.createChat("Cross Goal Chat", undefined, { goalId: delGoalG2.id }, true);
		stores.chatStore.saveSettings(crossGoalChat.id, {
			libraryAccess: { mode: "selected", allowedIds: [delX.id] },
			goalLibrarySync: { syncedIds: [delX.id] },
		});
		db.prepare("UPDATE chats SET goal_id = ? WHERE id = ?").run(delGoalG1.id, crossGoalChat.id);

		assert.equal(deleteGoal(delGoalG1.id), true);

		// Corrupt-context chat keeps its exact valid settings (mode="off" and model preserved, never widened to G1's delA)
		const corruptAfter = stores.chatStore.getChat(corruptChat.id)!;
		assert.equal(corruptAfter.settings?.libraryAccess?.mode, "off", "Corrupt context must never widen mode='off' settings");
		assert.deepEqual(corruptAfter.settings?.libraryAccess?.allowedIds, []);
		assert.deepEqual(corruptAfter.settings?.model, { provider: "openai", id: "gpt-4o" });

		// Cross-goal chat keeps G2 context + G2 settings untouched, while stale SQL goal_id column is reconciled to G2
		const crossAfter = stores.chatStore.getChat(crossGoalChat.id)!;
		assert.equal(crossAfter.learningContext?.goalId, delGoalG2.id);
		assert.deepEqual(crossAfter.settings?.libraryAccess?.allowedIds, [delX.id], "Deleting G1 must never touch G2 session settings");
		assert.deepEqual(crossAfter.settings?.goalLibrarySync?.syncedIds, [delX.id]);
		const crossRow = db.prepare("SELECT goal_id FROM chats WHERE id = ?").get(crossGoalChat.id) as { goal_id: string | null };
		assert.equal(crossRow.goal_id, delGoalG2.id);
	});
});
