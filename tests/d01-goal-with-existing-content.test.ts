import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import type { MockExamSimulation } from "../src/core/contracts/exam-sim.ts";
import type { LearningGoal } from "../src/core/contracts/goals.ts";

// Isolate LH_DATA_DIR before importing config/server modules. Never touches a real profile.
const TEMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "lh-d01-"));
const DATA_DIR = path.join(TEMP_ROOT, "profile");
const AUTH_FILE = path.join(TEMP_ROOT, "auth.json");
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.writeFileSync(AUTH_FILE, "{}\n");
const savedEnv = { LH_DATA_DIR: process.env.LH_DATA_DIR, LH_AUTH_FILE: process.env.LH_AUTH_FILE };
process.env.LH_DATA_DIR = DATA_DIR;
process.env.LH_AUTH_FILE = AUTH_FILE;

const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const boot = bootstrapProfileStorage(DATA_DIR);
assert.equal(boot.ok, true, boot.ok ? "" : `bootstrap failed: ${boot.error}`);
if (boot.ok) boot.lease.release();

const server = await import("../src/server/index.ts");
const core = await import("../src/core/index.ts");
const { POST: postGoal, GET: getGoals } = await import("../app/api/goals/route.ts");
const { GET: getGoalRoute, PUT: putGoalRoute, DELETE: deleteGoalRoute } = await import("../app/api/goals/[id]/route.ts");
const { GET: getLinksRoute, POST: postLinkRoute, DELETE: deleteLinkRoute } = await import("../app/api/goals/[id]/links/route.ts");
const { GET: getChatsRoute } = await import("../app/api/chats/route.ts");
const { closeAllAppDbs } = await import("../src/store/sqlite/db.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");

const FLASHCARDS_FILE = path.join(DATA_DIR, "core-plugin-data", "flashcards", "flashcards.json");

function writeFlashcards(cards: Array<{ id: string; question: string; answer: string; deck?: string }>): void {
	fs.mkdirSync(path.dirname(FLASHCARDS_FILE), { recursive: true });
	const propositions: Record<string, unknown> = {};
	const deckIds = new Map<string, string[]>();
	for (const card of cards) {
		propositions[card.id] = {
			id: card.id,
			origin: "manual",
			name: card.question,
			statement: card.answer,
			cues: [{ id: `cue_${card.id}`, question: card.question, answer: card.answer }],
			schedule: { state: 0, due: 0, reps: 0 },
			version: 1,
			archived: false,
		};
		if (card.deck) {
			const list = deckIds.get(card.deck) ?? [];
			list.push(card.id);
			deckIds.set(card.deck, list);
		}
	}
	const decks = [...deckIds.entries()].map(([name, ids], index) => ({
		id: `deck_${index + 1}`,
		name,
		propositionIds: ids,
	}));
	fs.writeFileSync(
		FLASHCARDS_FILE,
		JSON.stringify({
			version: 1,
			revision: 1,
			settings: { newPerDay: 20, retention: 0.9, learningSteps: [1, 10], relearningSteps: [10], dayStart: 4, fuzz: false, chunkBudget: 4000, modelOverride: null },
			decks,
			propositions,
			reviews: [],
			batches: [],
		}),
	);
}

function makeSimulation(id: string, goalId?: string): MockExamSimulation {
	const now = "2026-12-30T10:00:00.000Z";
	return {
		id,
		title: `Übung ${id}`,
		subject: "Chemie",
		...(goalId ? { goalId } : {}),
		sourceMode: "goal_scope",
		status: "draft",
		durationMinutes: 30,
		permittedAids: [],
		instructions: "Bearbeite alle Aufgaben.",
		tasks: [
			{
				id: "t1",
				number: 1,
				title: "Säuren",
				prompt: "Erkläre Säuren.",
				maxPoints: 5,
				estimatedMinutes: 10,
				operators: ["explain"],
				competencyIds: [],
				hiddenRubric: [],
			},
		],
		answers: {},
		elapsedSeconds: 0,
		createdAt: now,
		updatedAt: now,
	};
}

async function jsonRequest(url: string, method: string, body: unknown): Promise<Request> {
	return new Request(url, {
		method,
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	});
}

function emptyProfile() {
	return core.createEmptyPersonalProfile();
}

beforeEach(() => {
	for (const goal of server.stores.goalsStore.listGoals()) server.stores.goalsStore.deleteGoal(goal.id);
	for (const chat of server.stores.chatStore.listChats()) server.stores.chatStore.deleteChat(chat.id);
	for (const sim of server.stores.examSimStore.listSimulations()) server.stores.examSimStore.deleteSimulation(sim.id);
	fs.rmSync(path.join(DATA_DIR, "core-plugin-data"), { recursive: true, force: true });
	server.savePersonalProfile(emptyProfile());
});

after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	if (savedEnv.LH_DATA_DIR === undefined) delete process.env.LH_DATA_DIR;
	else process.env.LH_DATA_DIR = savedEnv.LH_DATA_DIR;
	if (savedEnv.LH_AUTH_FILE === undefined) delete process.env.LH_AUTH_FILE;
	else process.env.LH_AUTH_FILE = savedEnv.LH_AUTH_FILE;
	fs.rmSync(TEMP_ROOT, { recursive: true, force: true });
});

describe("D01 guided goal creation and explicit one-time profile adoption", () => {
	it("builds a deterministic editable plan draft before takeover", () => {
		const draft = core.buildGoalPlanDraft({
			title: "Organische Chemie",
			subject: "Chemie",
			topics: ["  Alkane  ", "Reaktionen", ""],
		});
		assert.equal(draft.modules[0]?.title, "Core Topics");
		assert.deepEqual(draft.nodes.map((node) => node.title), ["Alkane", "Reaktionen"]);
		assert.deepEqual(draft.nodes.map((node) => node.estimatedMinutes), [25, 25]);
		assert.deepEqual(draft.nodes[1]?.prerequisites, [draft.nodes[0]?.id]);
		assert.deepEqual(draft.scopeContract.includedTopics, ["Alkane", "Reaktionen"]);
	});

	it("rejects unconfirmed profile takeover and never reads the profile implicitly", async () => {
		server.savePersonalProfile({
			background: { kind: "university", fieldOfStudy: "Chemie" },
			goals: ["exam_prep"],
			subjects: [{ id: "sub_chem", name: "Chemie", strengths: "Stöchiometrie", difficulties: "Mechanismen", targetGrade: "1.3", instructions: "Schritte zeigen" }],
			preferences: { explanationDepth: "detailed", hintStyle: "guided", dailyGoalMinutes: 45, freeformNotes: "Beispiele zuerst" },
		});
		assert.equal(server.tutorContextActive(), false);

		const rejected = await postGoal(
			await jsonRequest("http://localhost/api/goals", "POST", {
				kind: "learning_goal",
				title: "Ohne Bestätigung",
				subject: "Chemie",
				profileAdoption: { confirmed: false, fields: { strengths: "Stöchiometrie" } },
			}),
		);
		assert.equal(rejected.status, 400);
		assert.equal(server.stores.goalsStore.listGoals().length, 0);

		// Even with saved profile data, a normal POST must not copy it without explicit confirmation.
		const plain = await postGoal(
			await jsonRequest("http://localhost/api/goals", "POST", {
				kind: "learning_goal",
				title: "Ohne Profil",
				subject: "Chemie",
			}),
		);
		assert.equal(plain.status, 201);
		const plainBody = (await plain.json()) as { goal: LearningGoal };
		assert.equal(plainBody.goal.adoptedProfile, undefined);
	});

	it("stores reviewed plan, optional date/material and explicit editable profile fields once, independent of tutor release", async () => {
		server.savePersonalProfile({
			background: { kind: "university", fieldOfStudy: "Chemie" },
			goals: ["exam_prep"],
			subjects: [{ id: "sub_chem", name: "Chemie", strengths: "Stöchiometrie", difficulties: "Mechanismen", targetGrade: "1.3", instructions: "Schritte zeigen" }],
			preferences: { explanationDepth: "detailed", hintStyle: "guided", dailyGoalMinutes: 45, freeformNotes: "Beispiele zuerst" },
		});
		assert.equal(server.tutorContextActive(), false, "adoption must work without tutor sharing");

		const examDate = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);
		const profileFields = {
			subjectId: "sub_chem",
			subjectName: "Chemie",
			strengths: "Stöchiometrie (bearbeitet)",
			difficulties: "Mechanismen",
			targetGrade: "1.3",
			instructions: "Schritte zeigen und begründen",
			explanationDepth: "detailed",
			hintStyle: "guided",
			dailyGoalMinutes: 45,
			freeformNotes: "Beispiele zuerst",
			learningGoals: ["exam_prep"],
		};
		const res = await postGoal(
			await jsonRequest("http://localhost/api/goals", "POST", {
				kind: "exam",
				title: "Chemie Klausur",
				subject: "Chemie",
				examDate,
				libraryRefs: [{ id: "lib_f_12345678", kind: "file", labelSnapshot: "Skript.pdf" }],
				modules: [{ id: "mod_core", title: "Meine Reihenfolge", order: 0 }],
				nodes: [
					{ id: "node_1", moduleId: "mod_core", title: "Säuren und Basen", description: "Grundlagen", operators: ["explain"], prerequisites: [], competencyIds: [], estimatedMinutes: 35 },
					{ id: "node_2", moduleId: "mod_core", title: "Titration", description: "Anwenden", operators: ["calculate"], prerequisites: ["node_1"], competencyIds: [], estimatedMinutes: 50 },
				],
				topics: ["Säuren und Basen", "Titration"],
				profileAdoption: { confirmed: true, fields: profileFields },
			}),
		);
		assert.equal(res.status, 201, await res.clone().text());
		const body = (await res.json()) as { goal: LearningGoal };
		const goal = body.goal;
		assert.equal(goal.examDate, examDate);
		assert.deepEqual(goal.libraryRefs?.map((ref) => ref.id), ["lib_f_12345678"]);
		assert.equal(goal.modules[0]?.title, "Meine Reihenfolge");
		assert.deepEqual(goal.nodes.map((node) => node.title), ["Säuren und Basen", "Titration"]);
		assert.deepEqual(goal.nodes.map((node) => node.estimatedMinutes), [35, 50]);
		assert.deepEqual(goal.nodes[1]?.operators, ["calculate"]);
		assert.equal(goal.adoptedProfile?.confirmedAt !== undefined, true);
		assert.equal(goal.adoptedProfile?.fields.strengths, "Stöchiometrie (bearbeitet)");
		assert.equal(goal.adoptedProfile?.fields.dailyGoalMinutes, 45);
		assert.equal(goal.adoptedProfile?.fields.explanationDepth, "detailed");
		assert.equal(goal.adoptedProfile?.fields.learningGoals?.[0], "exam_prep");

		// Later profile edits do not rewrite the goal snapshot (one-time copy).
		server.savePersonalProfile({
			background: { kind: "university", fieldOfStudy: "Physik" },
			goals: ["curiosity"],
			subjects: [{ id: "sub_chem", name: "Chemie", strengths: "Geändert", targetGrade: "1.0" }],
			preferences: { explanationDepth: "concise", dailyGoalMinutes: 10 },
		});
		const persisted = server.getGoalWithReadiness(goal.id);
		assert.equal(persisted?.goal.adoptedProfile?.fields.strengths, "Stöchiometrie (bearbeitet)");
		assert.equal(persisted?.goal.adoptedProfile?.fields.dailyGoalMinutes, 45);
		assert.equal(server.tutorContextActive(), false);

		// Reviewed plan survives reload through GET.
		const fetched = await getGoalRoute(new Request(`http://localhost/api/goals/${goal.id}`), { params: Promise.resolve({ id: goal.id }) });
		assert.equal(fetched.status, 200);
		const fetchedBody = (await fetched.json()) as { goal: LearningGoal };
		assert.equal(fetchedBody.goal.nodes[1]?.title, "Titration");
		assert.equal(fetchedBody.goal.adoptedProfile?.fields.instructions, "Schritte zeigen und begründen");
	});
});

describe("D01 linking existing sessions, exercises and cards by ID", () => {
	it("links one original into multiple goals without changing primary goal, access or originals; unlink never deletes", async () => {
		const goalA = server.createGoal({ kind: "learning_goal", title: "Ziel A", subject: "Chemie" });
		const goalB = server.createGoal({ kind: "learning_goal", title: "Ziel B", subject: "Chemie" });
		const goalC = server.createGoal({ kind: "learning_goal", title: "Ziel C", subject: "Chemie" });
		const launched = server.launchGoalSession(goalA.id, { mode: "teach" });
		const chatId = launched.chatId;
		server.stores.chatStore.saveSettings(chatId, {
			libraryAccess: { mode: "selected", allowedIds: ["lib_f_12345678"] },
			goalLibrarySync: { syncedIds: ["lib_f_12345678"] },
		});
		const sim = makeSimulation("sim_d01_1", goalA.id);
		server.stores.examSimStore.saveSimulation(sim);
		writeFlashcards([{ id: "card_1", question: "Was ist ein Ion?", answer: "Elektrisch geladenes Teilchen", deck: "Chemie" }]);
		const cardBytesBefore = fs.readFileSync(FLASHCARDS_FILE, "utf8");
		const chatBefore = server.stores.chatStore.getChat(chatId)!;
		const settingsBefore = structuredClone(chatBefore.settings);

		// Link same originals into B and C from the primary goal A too.
		for (const target of [goalB, goalC]) {
			const sessionLink = await postLinkRoute(
				await jsonRequest(`http://localhost/api/goals/${target.id}/links`, "POST", { kind: "session", id: chatId }),
				{ params: Promise.resolve({ id: target.id }) },
			);
			assert.equal(sessionLink.status, 201, await sessionLink.clone().text());
			const exerciseLink = await postLinkRoute(
				await jsonRequest(`http://localhost/api/goals/${target.id}/links`, "POST", { kind: "exercise", id: sim.id }),
				{ params: Promise.resolve({ id: target.id }) },
			);
			assert.equal(exerciseLink.status, 201, await exerciseLink.clone().text());
			const cardLink = await postLinkRoute(
				await jsonRequest(`http://localhost/api/goals/${target.id}/links`, "POST", { kind: "card", id: "card_1" }),
				{ params: Promise.resolve({ id: target.id }) },
			);
			assert.equal(cardLink.status, 201, await cardLink.clone().text());
		}
		assert.equal(server.linkGoalContent(goalA.id, "exercise", sim.id).added, true);
		await postLinkRoute(
			await jsonRequest(`http://localhost/api/goals/${goalA.id}/links`, "POST", { kind: "card", id: "card_1" }),
			{ params: Promise.resolve({ id: goalA.id }) },
		);
		// Duplicate link is idempotent and does not duplicate IDs.
		const duplicate = await postLinkRoute(
			await jsonRequest(`http://localhost/api/goals/${goalB.id}/links`, "POST", { kind: "card", id: "card_1" }),
			{ params: Promise.resolve({ id: goalB.id }) },
		);
		assert.equal(duplicate.status, 200);

		for (const target of [goalA, goalB, goalC]) {
			const goal = server.stores.goalsStore.getGoal(target.id)!;
			assert.deepEqual(goal.linkedSessionIds, [chatId]);
			assert.ok(goal.linkedExamSimIds.includes(sim.id));
			assert.deepEqual(goal.linkedCardIds, ["card_1"]);
		}
		const chatAfter = server.stores.chatStore.getChat(chatId)!;
		assert.equal(chatAfter.learningContext?.goalId, goalA.id, "primary goal is still authoritative");
		assert.deepEqual(chatAfter.settings, settingsBefore, "linking must not alter session access settings");
		assert.equal(server.stores.examSimStore.getSimulation(sim.id)?.goalId, goalA.id);
		assert.equal(fs.readFileSync(FLASHCARDS_FILE, "utf8"), cardBytesBefore, "linking must not copy or rewrite the flashcard original");

		// Goal B sees the linked session in its list/workspace query, but never treats it as its own primary teaching lesson.
		const chatsRes = await getChatsRoute(new Request(`http://localhost/api/chats?goalId=${goalB.id}`));
		assert.equal(chatsRes.status, 200);
		const chatsBody = (await chatsRes.json()) as { chats: Array<{ id: string }> };
		assert.ok(chatsBody.chats.some((chat) => chat.id === chatId));
		assert.deepEqual(server.getGoalWithReadiness(goalB.id)?.resumableTopicIds, []);

		// Changing B's library refs must never rewrite the access of a secondary-linked session owned by A.
		server.updateGoal(goalB.id, { libraryRefs: [{ id: "lib_f_87654321", kind: "file", labelSnapshot: "Andere.pdf" }] });
		assert.deepEqual(server.stores.chatStore.getChat(chatId)!.settings, settingsBefore);

		// Links route lists originals and marks them as linked.
		const linksRes = await getLinksRoute(new Request(`http://localhost/api/goals/${goalB.id}/links`), { params: Promise.resolve({ id: goalB.id }) });
		assert.equal(linksRes.status, 200);
		const linksBody = (await linksRes.json()) as {
			linked: { sessions: Array<{ id: string }>; exercises: Array<{ id: string }>; cards: Array<{ id: string }> };
			available: { sessions: Array<{ id: string; linked: boolean }>; exercises: Array<{ id: string; linked: boolean }>; cards: Array<{ id: string; linked: boolean }> };
		};
		assert.deepEqual(linksBody.linked.sessions.map((item) => item.id), [chatId]);
		assert.deepEqual(linksBody.linked.exercises.map((item) => item.id), [sim.id]);
		assert.deepEqual(linksBody.linked.cards.map((item) => item.id), ["card_1"]);
		assert.equal(linksBody.available.sessions.find((item) => item.id === chatId)?.linked, true);
		assert.equal(linksBody.available.exercises.find((item) => item.id === sim.id)?.linked, true);
		assert.equal(linksBody.available.cards.find((item) => item.id === "card_1")?.linked, true);

		// Unlink from B: original session, exercise and card remain intact; A/C links are unchanged.
		for (const [kind, id] of [["session", chatId], ["exercise", sim.id], ["card", "card_1"]] as const) {
			const unlink = await deleteLinkRoute(
				new Request(`http://localhost/api/goals/${goalB.id}/links?kind=${kind}&id=${encodeURIComponent(id)}`, { method: "DELETE" }),
				{ params: Promise.resolve({ id: goalB.id }) },
			);
			assert.equal(unlink.status, 200, await unlink.clone().text());
		}
		const bAfter = server.stores.goalsStore.getGoal(goalB.id)!;
		assert.deepEqual(bAfter.linkedSessionIds, []);
		assert.deepEqual(bAfter.linkedExamSimIds, []);
		assert.deepEqual(bAfter.linkedCardIds, []);
		assert.ok(server.stores.chatStore.getChat(chatId));
		assert.ok(server.stores.examSimStore.getSimulation(sim.id));
		assert.equal(fs.readFileSync(FLASHCARDS_FILE, "utf8"), cardBytesBefore);
		assert.equal(server.stores.chatStore.getChat(chatId)!.learningContext?.goalId, goalA.id);
		const cAfter = server.stores.goalsStore.getGoal(goalC.id)!;
		assert.deepEqual(cAfter.linkedSessionIds, [chatId]);
		assert.ok(cAfter.linkedExamSimIds.includes(sim.id));
		assert.deepEqual(cAfter.linkedCardIds, ["card_1"]);
	});

	it("cleans up references on goal, session, exercise and card deletion without deleting surviving originals", async () => {
		const goalA = server.createGoal({ kind: "learning_goal", title: "Löschen A", subject: "Chemie" });
		const goalB = server.createGoal({ kind: "learning_goal", title: "Löschen B", subject: "Chemie" });
		const chat = server.stores.chatStore.createChat("Sitzung", undefined, { goalId: goalA.id });
		const sim = makeSimulation("sim_d01_delete");
		server.stores.examSimStore.saveSimulation(sim);
		writeFlashcards([{ id: "card_keep", question: "Q1", answer: "A1" }, { id: "card_del", question: "Q2", answer: "A2" }]);
		for (const id of [goalA.id, goalB.id]) {
			assert.equal(server.linkGoalContent(id, "session", chat.id).added, true);
			assert.equal(server.linkGoalContent(id, "exercise", sim.id).added, true);
			assert.equal(server.linkGoalContent(id, "card", "card_keep").added, true);
			assert.equal(server.linkGoalContent(id, "card", "card_del").added, true);
		}

		// Deleting one goal never deletes linked originals or links owned by another goal.
		assert.equal(server.deleteGoal(goalA.id), true);
		assert.ok(server.stores.chatStore.getChat(chat.id));
		assert.ok(server.stores.examSimStore.getSimulation(sim.id));
		assert.ok(server.stores.goalsStore.getGoal(goalB.id)?.linkedCardIds?.includes("card_keep"));
		assert.equal(server.stores.chatStore.getChat(chat.id)!.learningContext?.goalId, undefined, "primary goal metadata is cleared when its goal is deleted");

		// Deleting a session prunes it from all goals.
		const delChat = await server.deleteChatSession(chat.id, "preserve-graph");
		assert.equal(delChat.ok, true);
		assert.deepEqual(server.stores.goalsStore.getGoal(goalB.id)?.linkedSessionIds, []);

		// Deleting an exercise simulation prunes it from all goals (not only its primary goal).
		assert.equal(server.deleteExamSimulation(sim.id), true);
		assert.deepEqual(server.stores.goalsStore.getGoal(goalB.id)?.linkedExamSimIds, []);

		// Deleting a card from the Flashcards store is reflected by pruning stale card links on the next goal read.
		writeFlashcards([{ id: "card_keep", question: "Q1", answer: "A1" }]);
		const pruned = server.getGoalWithReadiness(goalB.id);
		assert.deepEqual(pruned?.goal.linkedCardIds, ["card_keep"]);
		assert.deepEqual(server.stores.goalsStore.getGoal(goalB.id)?.linkedCardIds, ["card_keep"]);
	});
});

describe("D01 legacy plans, persistence and backup restore", () => {
	it("keeps legacy goals without new fields usable and preserves links plus adopted profile through V2 merge restore", async () => {
		const legacy: LearningGoal = {
			id: "goal_d01_legacy",
			kind: "learning_goal",
			title: "Alter Plan",
			subject: "Mathematik",
			status: "active",
			materials: [],
			scopeContract: { summary: "Alt", includedTopics: ["Ableitung"], excludedTopics: [], permittedAids: [], sourceAnchors: [] },
			modules: [{ id: "mod_core", title: "Core", order: 0 }],
			nodes: [{ id: "node_1", moduleId: "mod_core", title: "Ableitung", description: "Alt", operators: [], prerequisites: [], competencyIds: [], estimatedMinutes: 20 }],
			architectRounds: [],
			advisoryPivots: [],
			linkedSessionIds: [],
			linkedExamSimIds: [],
			createdAt: "2026-01-01T00:00:00.000Z",
			updatedAt: "2026-01-01T00:00:00.000Z",
		};
		server.stores.goalsStore.saveGoal(legacy);
		writeFlashcards([{ id: "card_legacy", question: "Ableitung?", answer: "Steigung", deck: "Mathe" }]);

		const legacyRes = await getGoalRoute(new Request("http://localhost/api/goals/goal_d01_legacy"), { params: Promise.resolve({ id: "goal_d01_legacy" }) });
		assert.equal(legacyRes.status, 200);
		const legacyLinks = await getLinksRoute(new Request("http://localhost/api/goals/goal_d01_legacy/links"), { params: Promise.resolve({ id: "goal_d01_legacy" }) });
		assert.equal(legacyLinks.status, 200);
		const linked = await postLinkRoute(
			await jsonRequest("http://localhost/api/goals/goal_d01_legacy/links", "POST", { kind: "card", id: "card_legacy" }),
			{ params: Promise.resolve({ id: "goal_d01_legacy" }) },
		);
		assert.equal(linked.status, 201, await linked.clone().text());
		assert.deepEqual(server.stores.goalsStore.getGoal("goal_d01_legacy")?.linkedCardIds, ["card_legacy"]);

		// New goal with adopted profile + links, for backup round-trip.
		const createdRes = await postGoal(
			await jsonRequest("http://localhost/api/goals", "POST", {
				kind: "learning_goal",
				title: "Neu mit Profil",
				subject: "Mathematik",
				nodes: [{ id: "node_1", moduleId: "mod_core", title: "Integral", description: "", operators: ["apply"], prerequisites: [], competencyIds: [], estimatedMinutes: 30 }],
				profileAdoption: { confirmed: true, fields: { strengths: "Analysis", dailyGoalMinutes: 30, learningGoals: ["long_term_mastery"] } },
			}),
		);
		assert.equal(createdRes.status, 201);
		const created = (await createdRes.json()) as { goal: LearningGoal };
		server.linkGoalContent(created.goal.id, "card", "card_legacy");
		const sim = makeSimulation("sim_restore");
		server.stores.examSimStore.saveSimulation(sim);
		server.linkGoalContent(created.goal.id, "exercise", sim.id);

		const backup = await server.createBackupSnapshotV2Async({ dataDir: DATA_DIR, reason: "manual", includeLibrary: false });
		// Remove local goals, simulate a restore into a profile missing them.
		server.stores.goalsStore.deleteGoal("goal_d01_legacy");
		server.stores.goalsStore.deleteGoal(created.goal.id);
		const restored = await server.restoreBackupSnapshotV2Async({ id: backup.id, dataDir: DATA_DIR, mode: "merge" });
		assert.equal(restored.dryRun, false);

		const restoredLegacy = server.stores.goalsStore.getGoal("goal_d01_legacy");
		assert.ok(restoredLegacy);
		assert.deepEqual(restoredLegacy.linkedCardIds, ["card_legacy"]);
		const restoredNew = server.getGoalWithReadiness(created.goal.id)?.goal;
		assert.ok(restoredNew);
		assert.equal(restoredNew.adoptedProfile?.fields.strengths, "Analysis");
		assert.equal(restoredNew.adoptedProfile?.fields.dailyGoalMinutes, 30);
		assert.deepEqual(restoredNew.linkedCardIds, ["card_legacy"]);
		assert.deepEqual(restoredNew.linkedExamSimIds, [sim.id]);
		assert.ok(server.stores.examSimStore.getSimulation(sim.id));

		// Update via PUT also keeps legacy plans usable and dedupes explicit card link arrays.
		const put = await putGoalRoute(
			await jsonRequest(`http://localhost/api/goals/${created.goal.id}`, "PUT", { linkedCardIds: ["card_legacy", "card_legacy"] }),
			{ params: Promise.resolve({ id: created.goal.id }) },
		);
		assert.equal(put.status, 200, await put.clone().text());
		assert.deepEqual(server.stores.goalsStore.getGoal(created.goal.id)?.linkedCardIds, ["card_legacy"]);

		// Deleting via API leaves originals intact.
		const del = await deleteGoalRoute(new Request(`http://localhost/api/goals/${created.goal.id}`, { method: "DELETE" }), { params: Promise.resolve({ id: created.goal.id }) });
		assert.equal(del.status, 200);
		assert.ok(server.stores.examSimStore.getSimulation(sim.id));
		assert.ok(fs.existsSync(FLASHCARDS_FILE));

		const listRes = await getGoals();
		assert.equal(listRes.status, 200);
	});
});
