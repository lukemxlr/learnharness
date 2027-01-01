import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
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
const { DELETE: deleteSimulationRoute } = await import("../app/api/exams/simulations/[id]/route.ts");
const { GET: getChatsRoute } = await import("../app/api/chats/route.ts");
const { packTarGz, unpackTarGz } = await import("../src/server/backup-archive.ts");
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

		// Reading a goal is never an explicit card deletion; an absent/changed card must not silently prune the stored link.
		writeFlashcards([{ id: "card_keep", question: "Q1", answer: "A1" }]);
		const storedBeforeRead = server.stores.goalsStore.getGoal(goalB.id)!;
		const afterRead = server.getGoalWithReadiness(goalB.id);
		assert.deepEqual([...(afterRead?.goal.linkedCardIds ?? [])].sort(), ["card_del", "card_keep"]);
		assert.deepEqual(server.stores.goalsStore.getGoal(goalB.id)?.linkedCardIds, storedBeforeRead.linkedCardIds);
		assert.equal(server.stores.goalsStore.getGoal(goalB.id)?.updatedAt, storedBeforeRead.updatedAt);
	});

	it("keeps card links intact while the flashcard catalog is temporarily missing or partially unreadable", async () => {
		const goal = server.createGoal({ kind: "learning_goal", title: "Karten-Links", subject: "Chemie" });
		writeFlashcards([
			{ id: "card_1", question: "Q1", answer: "A1" },
			{ id: "card_2", question: "Q2", answer: "A2" },
		]);
		const catalogBytes = fs.readFileSync(FLASHCARDS_FILE, "utf8");
		assert.equal(server.linkGoalContent(goal.id, "card", "card_1").added, true);
		assert.equal(server.linkGoalContent(goal.id, "card", "card_2").added, true);
		const expectedIds = server.stores.goalsStore.getGoal(goal.id)!.linkedCardIds!;
		const goalUpdatedAt = server.stores.goalsStore.getGoal(goal.id)!.updatedAt;

		// Missing file must not look like a complete empty catalog.
		fs.rmSync(FLASHCARDS_FILE);
		const missingGoal = await getGoalRoute(new Request(`http://localhost/api/goals/${goal.id}`), {
			params: Promise.resolve({ id: goal.id }),
		});
		assert.equal(missingGoal.status, 200);
		assert.deepEqual(((await missingGoal.json()) as { goal: LearningGoal }).goal.linkedCardIds, expectedIds);
		const missingLinks = await getLinksRoute(new Request(`http://localhost/api/goals/${goal.id}/links`), {
			params: Promise.resolve({ id: goal.id }),
		});
		assert.equal(missingLinks.status, 200);
		const missingLinksBody = (await missingLinks.json()) as { linked: { cards: Array<{ id: string }> } };
		assert.deepEqual(missingLinksBody.linked.cards.map((card) => card.id).sort(), [...expectedIds].sort());
		const missingList = await getGoals();
		assert.equal(missingList.status, 200);
		assert.deepEqual(server.stores.goalsStore.getGoal(goal.id)?.linkedCardIds, expectedIds);
		assert.equal(server.stores.goalsStore.getGoal(goal.id)?.updatedAt, goalUpdatedAt);

		// One malformed proposition makes the catalog partial; the skipped card's link must survive reads.
		const partial = JSON.parse(catalogBytes) as { propositions: Record<string, unknown> };
		partial.propositions.card_1 = "temporarily unreadable";
		fs.writeFileSync(FLASHCARDS_FILE, JSON.stringify(partial));
		const partialGoal = await getGoalRoute(new Request(`http://localhost/api/goals/${goal.id}`), {
			params: Promise.resolve({ id: goal.id }),
		});
		assert.equal(partialGoal.status, 200);
		assert.deepEqual(((await partialGoal.json()) as { goal: LearningGoal }).goal.linkedCardIds, expectedIds);
		assert.equal((await getGoals()).status, 200);
		assert.deepEqual(server.stores.goalsStore.getGoal(goal.id)?.linkedCardIds, expectedIds);
		assert.equal(server.stores.goalsStore.getGoal(goal.id)?.updatedAt, goalUpdatedAt);

		// Invalid JSON behaves the same, and restoring the catalog brings all links back.
		fs.writeFileSync(FLASHCARDS_FILE, "{ not valid json");
		assert.equal(
			(await getGoalRoute(new Request(`http://localhost/api/goals/${goal.id}`), {
				params: Promise.resolve({ id: goal.id }),
			})).status,
			200,
		);
		assert.deepEqual(server.stores.goalsStore.getGoal(goal.id)?.linkedCardIds, expectedIds);
		fs.writeFileSync(FLASHCARDS_FILE, catalogBytes);
		const restored = await getLinksRoute(new Request(`http://localhost/api/goals/${goal.id}/links`), {
			params: Promise.resolve({ id: goal.id }),
		});
		assert.equal(restored.status, 200);
		const restoredBody = (await restored.json()) as { linked: { cards: Array<{ id: string }> } };
		assert.deepEqual(restoredBody.linked.cards.map((card) => card.id).sort(), [...expectedIds].sort());
	});

	it("prevents deleting a secondary-linked exercise from a foreign goal context and only allows unlinking", async () => {
		const goalA = server.createGoal({ kind: "learning_goal", title: "Primärziel", subject: "Chemie" });
		const goalB = server.createGoal({ kind: "learning_goal", title: "Sekundärziel", subject: "Chemie" });
		const sim = makeSimulation("sim_d01_secondary", goalA.id);
		server.stores.examSimStore.saveSimulation(sim);
		assert.equal(server.linkGoalContent(goalB.id, "exercise", sim.id).added, true);

		const forbidden = await deleteSimulationRoute(
			new Request(`http://localhost/api/exams/simulations/${sim.id}?goalId=${goalB.id}`, { method: "DELETE" }),
			{ params: Promise.resolve({ id: sim.id }) },
		);
		assert.equal(forbidden.status, 409);
		assert.ok(server.stores.examSimStore.getSimulation(sim.id), "original exercise must survive secondary-context delete");
		assert.equal(server.stores.examSimStore.getSimulation(sim.id)?.goalId, goalA.id);
		assert.ok(server.stores.goalsStore.getGoal(goalB.id)?.linkedExamSimIds.includes(sim.id));

		assert.equal(server.deleteExamSimulation(sim.id, goalB.id), false);
		assert.ok(server.stores.examSimStore.getSimulation(sim.id));

		const unlink = await deleteLinkRoute(
			new Request(`http://localhost/api/goals/${goalB.id}/links?kind=exercise&id=${encodeURIComponent(sim.id)}`, {
				method: "DELETE",
			}),
			{ params: Promise.resolve({ id: goalB.id }) },
		);
		assert.equal(unlink.status, 200);
		assert.deepEqual(server.stores.goalsStore.getGoal(goalB.id)?.linkedExamSimIds, []);
		assert.ok(server.stores.examSimStore.getSimulation(sim.id), "unlinking must keep the original");
		assert.equal(server.stores.examSimStore.getSimulation(sim.id)?.goalId, goalA.id);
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

describe("D01 direct API validation, profile snapshot editing and backup hardening", () => {
	it("validates linked session, exercise and card IDs on POST and PUT and never stores unknown or wrong-type IDs", async () => {
		const chat = server.stores.chatStore.createChat("Vorhandene Sitzung", undefined, {});
		const sim = makeSimulation("sim_d01_api_validate");
		server.stores.examSimStore.saveSimulation(sim);
		writeFlashcards([{ id: "card_validate", question: "Q", answer: "A" }]);

		const invalidPosts: Array<Record<string, unknown>> = [
			{ title: "Unbekannte Sitzung", linkedSessionIds: ["chat_missing"] },
			{ title: "Unbekannte Übung", linkedExamSimIds: ["sim_missing"] },
			{ title: "Chat als Übung", linkedExamSimIds: [chat.id] },
			{ title: "Übung als Sitzung", linkedSessionIds: [sim.id] },
			{ title: "Unbekannte Karte", linkedCardIds: ["card_missing"] },
		];
		for (const payload of invalidPosts) {
			const res = await postGoal(await jsonRequest("http://localhost/api/goals", "POST", { kind: "learning_goal", ...payload }));
			assert.ok(res.status >= 400 && res.status < 500, `expected POST rejection for ${payload.title}, got ${res.status}`);
		}
		assert.equal(server.stores.goalsStore.listGoals().length, 0);

		const validPost = await postGoal(
			await jsonRequest("http://localhost/api/goals", "POST", {
				kind: "learning_goal",
				title: "Gültiges Ziel",
				linkedSessionIds: [chat.id],
				linkedExamSimIds: [sim.id],
				linkedCardIds: ["card_validate"],
			}),
		);
		assert.equal(validPost.status, 201, await validPost.clone().text());
		const created = ((await validPost.json()) as { goal: LearningGoal }).goal;
		assert.deepEqual(created.linkedSessionIds, [chat.id]);
		assert.deepEqual(created.linkedExamSimIds, [sim.id]);
		assert.deepEqual(created.linkedCardIds, ["card_validate"]);

		for (const patch of [
			{ linkedSessionIds: ["chat_missing"] },
			{ linkedExamSimIds: [chat.id] },
			{ linkedSessionIds: [sim.id] },
			{ linkedCardIds: ["card_missing"] },
			{ linkedCardIds: ["  "] },
		]) {
			const res = await putGoalRoute(
				await jsonRequest(`http://localhost/api/goals/${created.id}`, "PUT", patch),
				{ params: Promise.resolve({ id: created.id }) },
			);
			assert.ok(res.status >= 400 && res.status < 500, `expected PUT rejection for ${JSON.stringify(patch)}, got ${res.status}`);
		}
		const stored = server.stores.goalsStore.getGoal(created.id)!;
		assert.deepEqual(stored.linkedSessionIds, [chat.id]);
		assert.deepEqual(stored.linkedExamSimIds, [sim.id]);
		assert.deepEqual(stored.linkedCardIds, ["card_validate"]);
		assert.throws(() => server.updateGoal(created.id, { linkedExamSimIds: [chat.id] }));
		assert.throws(() => server.createGoal({ kind: "learning_goal", title: "Direkt ungültig", subject: "Chemie", linkedCardIds: ["card_missing"] }));
	});

	it("shows, edits and validates the goal profile snapshot through PUT/updateGoal without changing profile or tutor release", async () => {
		server.savePersonalProfile({
			background: { kind: "university", fieldOfStudy: "Chemie" },
			goals: ["exam_prep"],
			subjects: [{ id: "sub_chem", name: "Chemie", strengths: "Stöchiometrie", targetGrade: "1.3" }],
			preferences: { explanationDepth: "detailed", hintStyle: "guided", dailyGoalMinutes: 45, freeformNotes: "Alt" },
		});
		const profileBefore = server.getPersonalProfile();
		assert.equal(server.tutorContextActive(), false);

		const createdRes = await postGoal(
			await jsonRequest("http://localhost/api/goals", "POST", {
				kind: "learning_goal",
				title: "Snapshot-Ziel",
				subject: "Chemie",
				profileAdoption: { confirmed: true, fields: { strengths: "Stöchiometrie", dailyGoalMinutes: 45, explanationDepth: "detailed" } },
			}),
		);
		assert.equal(createdRes.status, 201);
		const created = ((await createdRes.json()) as { goal: LearningGoal }).goal;
		const originalConfirmedAt = created.adoptedProfile!.confirmedAt;

		const edited = await putGoalRoute(
			await jsonRequest(`http://localhost/api/goals/${created.id}`, "PUT", {
				adoptedProfile: {
					confirmedAt: originalConfirmedAt,
					fields: { strengths: "Grundlagen gefestigt", dailyGoalMinutes: 60, explanationDepth: "concise", hintStyle: "minimal" },
				},
			}),
			{ params: Promise.resolve({ id: created.id }) },
		);
		assert.equal(edited.status, 200, await edited.clone().text());
		const editedBody = (await edited.json()) as { goal: LearningGoal };
		assert.equal(editedBody.goal.adoptedProfile?.fields.strengths, "Grundlagen gefestigt");
		assert.equal(editedBody.goal.adoptedProfile?.fields.dailyGoalMinutes, 60);
		assert.equal(editedBody.goal.adoptedProfile?.fields.explanationDepth, "concise");
		assert.deepEqual(server.getPersonalProfile(), profileBefore, "editing the goal snapshot must not mutate the global profile");
		assert.equal(server.tutorContextActive(), false, "editing the goal snapshot must not activate tutor sharing");

		const invalid = await putGoalRoute(
			await jsonRequest(`http://localhost/api/goals/${created.id}`, "PUT", {
				adoptedProfile: { confirmedAt: originalConfirmedAt, fields: { dailyGoalMinutes: 9999 } },
			}),
			{ params: Promise.resolve({ id: created.id }) },
		);
		assert.equal(invalid.status, 400);
		assert.equal(server.stores.goalsStore.getGoal(created.id)?.adoptedProfile?.fields.dailyGoalMinutes, 60);
		assert.throws(() =>
			server.updateGoal(created.id, {
				adoptedProfile: { confirmedAt: originalConfirmedAt, fields: { explanationDepth: "invalid" as never } },
			}),
		);

		// Later global profile changes still do not rewrite the edited goal snapshot.
		server.savePersonalProfile({
			background: { kind: "university", fieldOfStudy: "Physik" },
			goals: ["curiosity"],
			subjects: [{ id: "sub_chem", name: "Chemie", strengths: "Ganz anders", targetGrade: "1.0" }],
			preferences: { explanationDepth: "balanced", dailyGoalMinutes: 10 },
		});
		const persisted = server.getGoalWithReadiness(created.id)?.goal;
		assert.equal(persisted?.adoptedProfile?.fields.strengths, "Grundlagen gefestigt");
		assert.equal(persisted?.adoptedProfile?.fields.dailyGoalMinutes, 60);
		assert.equal(server.tutorContextActive(), false);

		const viaAdoption = await putGoalRoute(
			await jsonRequest(`http://localhost/api/goals/${created.id}`, "PUT", {
				profileAdoption: { confirmed: true, fields: { strengths: "Über Adoption", dailyGoalMinutes: 30, explanationDepth: "balanced" } },
			}),
			{ params: Promise.resolve({ id: created.id }) },
		);
		assert.equal(viaAdoption.status, 200, await viaAdoption.clone().text());
		assert.equal(server.stores.goalsStore.getGoal(created.id)?.adoptedProfile?.fields.strengths, "Über Adoption");
		const invalidAdoption = await putGoalRoute(
			await jsonRequest(`http://localhost/api/goals/${created.id}`, "PUT", {
				profileAdoption: { confirmed: true, fields: { dailyGoalMinutes: 999 } },
			}),
			{ params: Promise.resolve({ id: created.id }) },
		);
		assert.equal(invalidAdoption.status, 400);
		assert.equal(server.stores.goalsStore.getGoal(created.id)?.adoptedProfile?.fields.dailyGoalMinutes, 30);
	});

	it("rejects V2 backup archives with invalid linkedCardIds or adoptedProfile while keeping valid roundtrips green", async () => {
		writeFlashcards([{ id: "card_backup", question: "Q", answer: "A" }]);
		const createdRes = await postGoal(
			await jsonRequest("http://localhost/api/goals", "POST", {
				kind: "learning_goal",
				title: "Backup-Validierung",
				subject: "Chemie",
				profileAdoption: { confirmed: true, fields: { strengths: "Fest", dailyGoalMinutes: 30 } },
			}),
		);
		assert.equal(createdRes.status, 201);
		const goal = ((await createdRes.json()) as { goal: LearningGoal }).goal;
		assert.equal(server.linkGoalContent(goal.id, "card", "card_backup").added, true);

		const snap = await server.createBackupSnapshotV2Async({ dataDir: DATA_DIR, reason: "manual", includeLibrary: false });
		const archivePath = path.join(DATA_DIR, ".backups", `${snap.id}.tar.gz`);
		const archiveBytes = fs.readFileSync(archivePath);

		async function tamperGoal(mutate: (payload: Record<string, unknown>) => void): Promise<Buffer> {
			const entries = unpackTarGz(archiveBytes);
			const dbEntry = entries.find((entry) => entry.path === "learnharness.db");
			assert.ok(dbEntry);
			const tmpDb = path.join(TEMP_ROOT, `tamper-${Date.now()}-${Math.random().toString(16).slice(2)}.db`);
			fs.writeFileSync(tmpDb, dbEntry.bytes);
			const db = new DatabaseSync(tmpDb);
			try {
				const row = db.prepare("SELECT payload_json FROM goals WHERE id = ?").get(goal.id) as { payload_json: string } | undefined;
				assert.ok(row);
				const payload = JSON.parse(row.payload_json) as Record<string, unknown>;
				mutate(payload);
				db.prepare("UPDATE goals SET payload_json = ? WHERE id = ?").run(JSON.stringify(payload), goal.id);
			} finally {
				db.close();
			}
			const tamperedDb = fs.readFileSync(tmpDb);
			fs.rmSync(tmpDb, { force: true });
			const manifestEntry = entries.find((entry) => entry.path === "backup-manifest.json");
			assert.ok(manifestEntry);
			const manifest = JSON.parse(manifestEntry.bytes.toString("utf8")) as {
				fileChecksums?: Record<string, string>;
			};
			if (manifest.fileChecksums) {
				manifest.fileChecksums["learnharness.db"] = createHash("sha256").update(tamperedDb).digest("hex");
			}
			return packTarGz(
				entries.map((entry) => {
					if (entry.path === "learnharness.db") return { ...entry, bytes: tamperedDb };
					if (entry.path === "backup-manifest.json") {
						return { ...entry, bytes: Buffer.from(`${JSON.stringify(manifest, null, "\t")}\n`, "utf8") };
					}
					return entry;
				}),
			);
		}

		const invalidCardsArchive = await tamperGoal((payload) => {
			payload.linkedCardIds = "not-an-array";
		});
		await assert.rejects(
			() =>
				server.restoreFromArchiveSourceV2Async({
					source: invalidCardsArchive,
					targetDir: DATA_DIR,
					mode: "replace",
					dryRun: true,
					safetyReason: "pre-restore",
				}),
			/semantic validation.*linkedCardIds/i,
		);
		const invalidProfileArchive = await tamperGoal((payload) => {
			payload.adoptedProfile = {
				confirmedAt: "2026-12-30T10:00:00.000Z",
				fields: { dailyGoalMinutes: "45", explanationDepth: "impossible" },
			};
		});
		await assert.rejects(
			() =>
				server.restoreFromArchiveSourceV2Async({
					source: invalidProfileArchive,
					targetDir: DATA_DIR,
					mode: "replace",
					dryRun: true,
					safetyReason: "pre-restore",
				}),
			/semantic validation.*adoptedProfile/i,
		);
		assert.equal(server.stores.goalsStore.getGoal(goal.id)?.title, "Backup-Validierung");
	});
});
