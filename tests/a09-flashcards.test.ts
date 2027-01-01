import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, beforeEach, it } from "node:test";
import type { LhMessage } from "../src/core/native-messages.ts";

const TEST_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "lh-a09-"));
process.env.LH_DATA_DIR = TEST_ROOT;
process.env.LH_AUTH_FILE = path.join(TEST_ROOT, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}\n");

const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { closeAllAppDbs } = await import("../src/store/sqlite/db.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
const boot = bootstrapProfileStorage(TEST_ROOT);
assert.equal(boot.ok, true, "test profile bootstrap must succeed");

const { stores } = await import("../src/server/stores.ts");
const { ensureCompetency, recordTurnEvidence, getLearnerMemorySnapshot } = await import("../src/server/learner-memory.ts");
after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	fs.rmSync(TEST_ROOT, { recursive: true, force: true });
});

import { activate } from "../plugins/flashcards/src/backend.cjs";
import { isIndependentUnassistedProof } from "../src/core/learner/status.ts";
const { getActivityInsights } = await import("../src/server/activity-index.ts");
const { getDashboardSnapshot } = await import("../src/server/dashboard.ts");
const { flashcardSource } = await import("../src/server/flashcard-sources.ts");
const directory = path.join(TEST_ROOT, "core-plugin-data", "flashcards");
const file = path.join(directory, "flashcards.json");
const disk = () => JSON.parse(fs.readFileSync(file, "utf8"));
beforeEach(() => {
	fs.rmSync(file, { force: true });
	fs.writeFileSync(path.join(TEST_ROOT, "plugins-state.json"), JSON.stringify({ version: 1, enabled: { flashcards: true } }));
});

function plugin(dataDirectory = directory) {
	const ops = new Map<string, (input: object) => any>();
	activate({
		dataDirectory, flashcardSource, signal: new AbortController().signal, cleanup() {}, events: { emit() {} },
		workers: { register() {}, list: () => [] },
		learning: { graph: () => ({ propositions: stores.graphStore.readNodes(), chains: [] }) },
		learnerMemory: { snapshot: getLearnerMemorySnapshot },
		handle: (name: string, handler: (input: object) => unknown) => ops.set(name, handler),
	});
	return (name: string, input = {}) => ops.get(name)!(input);
}

function solve(id: string, at: number) {
	const chat = stores.chatStore.createChat("Check", "practice", { subject: "Chemistry", competencyIds: [id], sessionIntent: "blind_retest" });
	const messages = [
		{ role: "assistant", id: "p", stopReason: "toolUse", content: [{ type: "toolCall", id: "p", name: "problem", arguments: { statement: "Identify the ion", modelSolution: "Na+" } }] },
		{ role: "toolResult", id: "p-ok", toolName: "problem", toolCallId: "p", details: {}, content: [] },
		{ role: "custom", id: "a", customType: "practice-thinking", details: { problemCallId: "p", text: "Na+" } },
		{ role: "assistant", id: "c", stopReason: "toolUse", content: [{ type: "toolCall", id: "c", name: "conclude", arguments: { outcome: "solved", rung: "R0", verdict: "Correct" } }] },
		{ role: "toolResult", id: "c-ok", toolName: "conclude", toolCallId: "c", details: {}, content: [] },
	].map(m => ({ ...m, timestamp: at })) as LhMessage[];
	stores.chatStore.saveMessages(chat.id, messages);
	recordTurnEvidence(stores.chatStore.getChat(chat.id)!);
	return stores.learnerStore.readEvidence().find(e => e.chatId === chat.id)!;
}

it("protects only explicit solutions at reveal, across abort, restart, day rollover and the configured proof gap", t => {
	const now = new Date(2026, 11, 3, 3, 59).getTime();
	t.mock.method(Date, "now", () => now);
	stores.settingsStore.writeSettings({ version: 2, learner: { consolidationMinGapHours: 3 } });
	const skill = (topic: string) => ensureCompetency({ subject: "Chemistry", topic, title: topic }).id;
	const id = skill("Ions"), other = skill("Acids");
	const call = plugin();
	const deckId = call("create-deck", { name: "Chemistry" }).decks[0].id;
	const input = { name: "Ion", deckId, question: "Ion?", answer: "Na+", requestId: "ion", solutionFor: id };
	call("create-card", input);
	const ticketId = call("next-review").ticket.id;
	assert.equal(isIndependentUnassistedProof(solve(id, now - 1)), true);
	call("reveal-review", { ticketId });
	assert.equal(disk().reviews.length, 0);
	assert.equal(plugin()("get-state").propositions[0].schedule.reps, 0);
	assert.equal(isIndependentUnassistedProof(solve(other, now + 120000)), true);
	const supported = solve(id, now + 3 * 3600000 - 1);
	assert.equal(supported.independence, "assisted");
	assert.notEqual(supported.original.rung, "R0");
	assert.equal(isIndependentUnassistedProof(supported), false);
	const action = (at: number) => getDashboardSnapshot(new Date(at)).recommendationsByBudget["25"]
		.find(a => a.id === "blind_retest:" + id);
	assert.match(action(now + 3 * 3600000 - 1)!.reason, /recently saw/);
	assert.doesNotMatch(action(now + 3 * 3600000)!.reason, /recently saw/);
	assert.equal(getLearnerMemorySnapshot(new Date(now + 3 * 3600000)).competencies.find(c => c.id === id)?.state.dueState, "blind_retest_due");
	const beforeRating=disk();
	const due=Object.keys(beforeRating.propositions)[0]!;
	Object.assign(beforeRating.propositions[due].schedule,{state:1,due:now-1});
	fs.writeFileSync(file,JSON.stringify(beforeRating));
	assert.deepEqual(getDashboardSnapshot(new Date(now+3*3600000)).reviewPool?.checksByCard?.[due],[id]);
	assert.equal(isIndependentUnassistedProof(solve(id, now + 3 * 3600000)), true);
});

it("limits help on a mixed answer to the linked competency, including after an ID merge", async () => {
	const { cardSupport } = await import("../src/server/flashcard-evidence.ts");
	const { openStore } = await import("../plugins/flashcards/src/store.cjs");
	const skill = (topic: string) => ensureCompetency({ subject: "Music", topic, title: topic }).id;
	const id = skill("Rhythm"), other = skill("Pitch"), now = Date.now();
	const template = solve(skill("Dynamics"), now);
	openStore(directory).change((s: ReturnType<typeof disk>) => { s.solutionReveals = [{ competencyId: "old", at: now - 1 }]; });
	const mixed = { ...template, id: "ev_mixed", dedupeKey: "mixed", competencyIds: [id, other] };
	cardSupport(new Map([["old", id]]))(mixed);
	stores.learnerStore.appendEvidence(mixed);
	const snapshot = getLearnerMemorySnapshot();
	const state = (key: string) => snapshot.competencies.find(c => c.id === key)!.state;
	assert.equal(state(id).independentProofCount, 0);
	assert.equal(state(id).dueState, "blind_retest_due");
	assert.equal(state(other).independentProofCount, 1);
});

it("Today launches the same due set across shared decks and excludes deckless, new and future targets", t => {
	stores.learnerStore.saveCompetencies([]);
	let now = Date.now();
	t.mock.method(Date, "now", () => now);
	const call = plugin();
	const deckId = call("create-deck", { name: "First" }).decks[0].id;
	call("create-card", { name: "Ion", deckId, question: "Ion?", answer: "Na+", requestId: "ion" });
	const deckIds = call("create-deck", { name: "Second" }).decks.map((d: {id: string}) => d.id);
	const ticket = call("next-review").ticket;
	call("set-memberships", { propositionId: ticket.propositionId, deckIds });
	const { id: ticketId } = call("next-review").ticket;
	call("reveal-review", { ticketId });
	const concurrent = call("next-review").ticket;
	call("reveal-review", { ticketId: concurrent.id });
	const rating = { ticketId, requestId: "once", rating: 1 };
	call("rate-review", rating);
	call("rate-review", rating);
	assert.throws(() => call("rate-review", { ...rating, ticketId: concurrent.id, requestId: "again" }));
	assert.equal(disk().reviews.length, 1);
	const at = new Date(disk().reviews[0].at);
	const activity = getActivityInsights({ subjectFilter: "flashcards", now: at });
	assert.equal(activity.summary.flashcardReviews, 1);
	assert.equal(activity.hourMinutes[at.getHours()], 1);
	assert.equal(getActivityInsights({ subjectFilter: "Unrelated", now: at }).summary.flashcardReviews, 0);
	assert.deepEqual(call("get-state").decks.map((d: { newToday: number }) => d.newToday), [1, 1]);
	call("create-card", { name: "New", deckId: deckIds[0], question: "Fact", answer: "A", requestId: "new" });
	const snapshot = () => getDashboardSnapshot(new Date(now));
	assert.equal(snapshot().flashcards.dueNow, 0);
	now = disk().propositions[ticket.propositionId].schedule.due;
	const snap = snapshot();
	assert.equal(snap.flashcards.dueNow, 1);
	assert.deepEqual(snap.reviewPool?.cards,[ticket.propositionId]);
	const schedule=disk().propositions[ticket.propositionId].schedule;
	assert.equal(call("next-review",{dueOnly:true,propositionIds:snap.reviewPool?.cards}).ticket.propositionId,ticket.propositionId);
	assert.equal(call("next-review",{dueOnly:true,propositionIds:[]}).ticket,null);
	assert.deepEqual(disk().propositions[ticket.propositionId].schedule,schedule);
	assert.equal(disk().reviews.length,1);
	assert.deepEqual(snap.flashcards.decks.map(d => d.due), [1, 1]);
	assert.deepEqual(snap.recommendationsByBudget["25"].find(a => a.kind === "flashcards")?.launch, { type: "navigate", href: "/plugins/flashcards/library?review=due" });
	assert.equal(call("next-review", { dueOnly: true }).remaining, 1);
	const saved = disk();
	for (const d of saved.decks) d.propositionIds = d.propositionIds.filter((pid: string) => pid !== ticket.propositionId);
	fs.writeFileSync(file, JSON.stringify(saved));
	assert.equal(snapshot().flashcards.dueNow, 0);
	assert.equal(plugin()("next-review", { dueOnly: true }).ticket, null);
});

it("keeps facts, activity and independent application separate even for many successes on the same topic", async () => {
	const { getOrBuildActivityIndex } = await import("../src/server/activity-index.ts");
	const id = ensureCompetency({ subject: "Physics", topic: "Units", title: "Units" }).id;
	const now = new Date().toISOString();
	stores.learnerStore.saveWatchpoints([{
		id: "wp_units", subject: "Physics", topic: "Units", competencyIds: [id], title: "Units",
		pattern: "Forgot unit", status: "active", missClass: "cue", source: "manual", evidenceIds: [],
		createdAt: now, updatedAt: now,
	}]);
	const call = plugin();
	const deckId = call("create-deck", { name: "Physics" }).decks[0].id;
	const before = stores.learnerStore.readEvidence();
	for (let i = 0; i < 16; i++) {
		const source = i ? { kind: "topic", id } : { kind: "watchpoint", id: "wp_units" };
		const card = call("create-card", { deckId, source, name: "Fact", question: "Unit?", answer: "m", requestId: "fact-" + i });
		assert.deepEqual(disk().propositions[card.propositionId].source.competencyIds, [id]);
		const ticketId = call("next-review").ticket.id;
		call("reveal-review", { ticketId });
		call("rate-review", { ticketId, requestId: "rate-" + i, rating: 4 });
	}
	assert.equal(disk().solutionReveals, undefined);
	assert.equal(getOrBuildActivityIndex().flashcardsWatermark?.reviewCount, 16);
	const activity = getActivityInsights({ subjectFilter: "PHYSICS" });
	assert.equal(activity.summary.flashcardReviews, 16);
	assert.equal(activity.hourMinutes.reduce((sum, minutes) => sum + minutes, 0), 6);
	assert.equal(getActivityInsights({ subjectFilter: "Flashcards" }).summary.flashcardReviews, 0);
	assert.deepEqual(stores.learnerStore.readEvidence(), before);
	assert.equal(getLearnerMemorySnapshot().competencies.find(c => c.id === id)?.state.dueState, "blind_retest_due");
	assert.equal(isIndependentUnassistedProof(solve(id, Date.now())), true);
	stores.learnerStore.saveWatchpoints([]);
});

it("orders a due check ahead of a large revealing queue only for the same canonical competency", async () => {
	const { buildRecommendationsByBudget } = await import("../src/core/learner/recommendations.ts");
	const id = ensureCompetency({ subject: "Math", topic: "Area", title: "Area" }).id;
	const comp = getLearnerMemorySnapshot().competencies.find(c => c.id === id)!;
	const choices = (solutionCompetencyIds: string[]) => buildRecommendationsByBudget({
		competencies: [{ ...comp, state: { ...comp.state, dueState: "refresh_due" } }],
		canonicalCompetencyIds: { merged: id }, goals: [], watchpoints: [],
		flashcards: { enabled: true, available: true, decks: [], dueNow: 16, overdueCount: 0, totalCards: 16, solutionCompetencyIds },
	})["25"].map(a => a.kind);
	assert.deepEqual(choices([id]), ["refresh_check", "flashcards"]);
	assert.deepEqual(choices(["merged"]), choices([id]));
	assert.deepEqual(choices(["another"]), ["flashcards", "refresh_check"]);
	assert.deepEqual(choices([]), choices(["another"]));
});

it("resolves only the selected Library file with current session access, even if a different id or path is supplied", async () => {
	const { uploadToLibrary, computeLibraryUsageMap } = await import("../src/server/library.ts");
	const { readFlashcardFile } = await import("../src/server/flashcard-sources.ts");
	const [book, secret] = (await uploadToLibrary({ files: ["Ions", "Unrelated"].map(title => ({
		relativePath: title + ".md", bytes: Buffer.from("# " + title),
	})) })).added;
	const chat = stores.chatStore.createChat("Chemistry");
	stores.chatStore.saveSettings(chat.id, { libraryAccess: { mode: "selected", allowedIds: [book!.id] } });
	const session = { kind: "session", id: chat.id };
	const ref = { ...session, libraryId: book!.id };
	assert.deepEqual(flashcardSource(session).files?.map(f => f.id), [book!.id]);
	assert.equal((await readFlashcardFile(ref)).markdown.trim(), "# Ions");
	await assert.rejects(readFlashcardFile({ ...session, libraryId: secret!.id }), /access/i);
	await assert.rejects(readFlashcardFile({ ...session, libraryId: "../other" }), /access/i);
	stores.chatStore.saveSettings(chat.id, { libraryAccess: { mode: "off", allowedIds: [] } });
	await assert.rejects(readFlashcardFile(ref), /access/i);
	const source = { kind: "library", id: book!.id };
	assert.equal((await readFlashcardFile(source)).source.libraryId, book!.id);
	const call = plugin();
	const deckId = call("create-deck", { name: "Library" }).decks[0].id;
	const card = { name: "Book", deckId, question: "Q?", answer: "A", requestId: "book" };
	assert.throws(() => call("create-card", { ...card, source: ref }), /access/i);
	const { propositionId } = call("create-card", { ...card, source });
	assert.deepEqual(computeLibraryUsageMap()[book!.id]?.flashcardIds, [propositionId]);
});

it("keeps a shared schedule on deck removal and persists graph removal with extraction and plugin off through V2 replace and merge", async t => {
	const { deleteGraphNode } = await import("../src/server/graph.ts");
	const { createBackupSnapshotV2, restoreBackupSnapshotV2Async } = await import("../src/server/backups-v2.ts");
	const { openStore } = await import("../plugins/flashcards/src/store.cjs");
	const { createSchedule } = await import("../plugins/flashcards/src/scheduler.cjs");
	const node = { id: "n_ion", name: "Ion", statement: "Sodium", aliases: [], provenance: [{ chatId: "source", messageId: "m" }], createdAt: new Date().toISOString() };
	stores.graphStore.appendNode(node);
	const store = openStore(directory);
	store.change((s: ReturnType<typeof disk>) => {
		s.solutionReveals = [{ competencyId: "ion", at: 20 }];
		s.propositions[node.id] = { ...node, origin: "graph", snapshot: node, cues: [{ id: "ion-cue", question: "Ion?", answer: "Na+" }], schedule: createSchedule(), version: 1 };
		for (const id of ["a", "b"]) s.decks.push({ id, name: id, propositionIds: [node.id], newLimit: 5 });
	});
	const call = plugin();
	const { ticket } = call("next-review", { deckIds: ["a"] });
	call("reveal-review", { ticketId: ticket.id });
	call("rate-review", { ticketId: ticket.id, requestId: "shared", rating: 4 });
	const schedule = disk().propositions[node.id].schedule;
	call("delete-deck", { id: "a" });
	const before = disk();
	stores.settingsStore.writeSettings({ version: 2, graph: { enabled: false } });
	assert.equal(call("get-state").propositions.find((p: { id: string }) => p.id === node.id).archived, false);
	assert.deepEqual(disk(), before);
	const active = createBackupSnapshotV2({ reason: "manual", dataDir: TEST_ROOT });
	fs.writeFileSync(path.join(TEST_ROOT, "plugins-state.json"), JSON.stringify({ version: 1, enabled: {} }));
	fs.writeFileSync(file, "{broken");
	assert.throws(() => deleteGraphNode(node.id));
	assert.ok(stores.graphStore.readNodes().some(n => n.id === node.id));
	assert.equal(fs.readFileSync(file, "utf8"), "{broken");
	fs.writeFileSync(file, JSON.stringify(before));
	const rename = fs.renameSync;
	const fault = t.mock.method(fs, "renameSync", (from: fs.PathLike, to: fs.PathLike) => {
		if (to === file) throw new Error("Archive write failed");
		rename(from, to);
	});
	assert.throws(() => deleteGraphNode(node.id), /Archive write failed/);
	fault.mock.restore();
	assert.ok(stores.graphStore.readNodes().some(n => n.id === node.id));
	assert.deepEqual(disk(), before);
	assert.equal(deleteGraphNode(node.id).ok, true);
	assert.equal(disk().propositions[node.id].archived, true);
	assert.equal(deleteGraphNode(node.id).ok, false);
	// A stale, already-open plugin must never overwrite the graph-side archive.
	call("save-deck", { id: "b", name: "Remaining" });
	const archived = createBackupSnapshotV2({ reason: "manual", dataDir: TEST_ROOT });
	const verify = () => {
		const state = plugin()("get-state");
		const card = state.propositions.find((p: { id: string }) => p.id === node.id);
		assert.deepEqual(card.memberships, ["b"]);
		assert.deepEqual(card.schedule, schedule);
		assert.deepEqual(card.cues, before.propositions[node.id].cues);
		assert.equal(card.archived, true);
		assert.deepEqual(disk().reviews, before.reviews);
		assert.deepEqual(disk().solutionReveals, before.solutionReveals);
	};
	verify();
	// A legacy store or an interruption after the node rewrite has no explicit flag yet.
	fs.writeFileSync(file, JSON.stringify(before));
	const implicit = createBackupSnapshotV2({ reason: "manual", dataDir: TEST_ROOT });
	await restoreBackupSnapshotV2Async({ id: active.id, mode: "merge", dataDir: TEST_ROOT });
	assert.ok(stores.graphStore.readNodes().some(n => n.id === node.id));
	verify();
	fs.writeFileSync(file, JSON.stringify(before));
	await restoreBackupSnapshotV2Async({ id: implicit.id, mode: "merge", dataDir: TEST_ROOT });
	verify();
	fs.writeFileSync(file, JSON.stringify(before));
	await restoreBackupSnapshotV2Async({ id: archived.id, mode: "replace", dataDir: TEST_ROOT });
	verify();
});

it("merge preserves exposures and archives regardless of card version and is idempotent", async () => {
	const { mergeFlashcardsJson } = await import("../src/server/flashcard-backup.ts");
	const state = { version: 1, decks: [], propositions: { n_ion: { version: 1, archived: true as boolean | undefined, cues: [] } },
		solutionReveals: [{ competencyId: "earlier", at: 1 }] };
	const archived = Buffer.from(JSON.stringify(state));
	const card = state.propositions.n_ion;
	card.archived = undefined;
	card.version += 10;
	state.solutionReveals = [{ competencyId: "comp_test", at: 20 }];
	const newer = Buffer.from(JSON.stringify(state));
	for (const [a,b] of [[archived, newer], [newer, archived]] as const) {
		const result = mergeFlashcardsJson(a, b);
		const merged = JSON.parse(result.mergedText);
		assert.equal(merged.propositions.n_ion.archived, true);
		assert.ok(merged.solutionReveals.length >= 2);
		assert.equal(mergeFlashcardsJson(Buffer.from(result.mergedText), b).mergedText, result.mergedText);
	}
});

it("retains the actual review across equal-version deck edits in either merge direction", async () => {
	const { mergeFlashcardsJson } = await import("../src/server/flashcard-backup.ts");
	const call = plugin();
	const a = call("create-deck", { name: "One" }).decks[0].id;
	const b = call("create-deck", { name: "Two" }).decks[1].id;
	const { propositionId } = call("create-card", { name: "Shared", deckId: a, question: "Q?", answer: "A", requestId: "one" });
	call("set-memberships", { propositionId, deckIds: [a,b] });
	const original = fs.readFileSync(file);
	call("delete-deck", { id: a });
	const edited = fs.readFileSync(file);
	fs.writeFileSync(file, original);
	const other = plugin();
	const ticketId = other("next-review").ticket.id;
	other("reveal-review", { ticketId });
	other("rate-review", { ticketId, requestId: "once", rating: 4 });
	const reviewed = fs.readFileSync(file);
	const expected = disk().propositions[propositionId];
	for (const [left, right] of [[edited, reviewed], [reviewed, edited]] as const) {
		const merged = mergeFlashcardsJson(left, right).mergedText;
		fs.writeFileSync(file, mergeFlashcardsJson(Buffer.from(merged), right).mergedText);
		const restart = plugin();
		assert.deepEqual(disk().propositions[propositionId].schedule, expected.schedule);
		assert.equal(disk().propositions[propositionId].firstReviewedAt, expected.firstReviewedAt);
		assert.equal(disk().reviews.length, 1);
		assert.equal(restart("next-review").ticket, null);
		assert.ok(restart("get-state").decks.every((d: {newToday: number}) => d.newToday === 1));
	}
});

it("merge preserves both divergent offline reviews while counting each card introduction once", async () => {
	const { mergeFlashcardsJson } = await import("../src/server/flashcard-backup.ts");
	const call = plugin();
	const a = call("create-deck", { name: "One" }).decks[0].id;
	const b = call("create-deck", { name: "Two" }).decks[1].id;
	const { propositionId: p1 } = call("create-card", { name: "Shared 1", deckId: a, question: "Q1?", answer: "A1", requestId: "c1" });
	const { propositionId: p2 } = call("create-card", { name: "Shared 2", deckId: a, question: "Q2?", answer: "A2", requestId: "c2" });
	call("set-memberships", { propositionId: p1, deckIds: [a, b] });
	call("set-memberships", { propositionId: p2, deckIds: [a, b] });
	const base = fs.readFileSync(file);

	// Profile A introduces p1 first (rating 4).
	const t1 = call("next-review", { propositionIds: [p1] }).ticket.id;
	call("reveal-review", { ticketId: t1 });
	call("rate-review", { ticketId: t1, requestId: "offline-a", rating: 4 });
	const firstReview = disk().reviews[0];
	const profileA = fs.readFileSync(file);

	// Profile B independently introduces p1 later the same day (rating 3) and also introduces p2.
	fs.writeFileSync(file, base);
	const other = plugin();
	const t2 = other("next-review", { propositionIds: [p1] }).ticket.id;
	other("reveal-review", { ticketId: t2 });
	other("rate-review", { ticketId: t2, requestId: "offline-b", rating: 3 });
	const t3 = other("next-review", { propositionIds: [p2] }).ticket.id;
	other("reveal-review", { ticketId: t3 });
	other("rate-review", { ticketId: t3, requestId: "offline-p2", rating: 4 });
	// Ensure profile B's p1 review has a strictly later timestamp on the same study day.
	const rawB = disk();
	const secondReview = rawB.reviews.find((r: { requestId: string }) => r.requestId === "offline-b");
	secondReview.at = firstReview.at + 60_000;
	rawB.propositions[p1].firstReviewedAt = secondReview.at;
	fs.writeFileSync(file, JSON.stringify(rawB));
	const profileB = fs.readFileSync(file);

	for (const [left, right] of [[profileA, profileB], [profileB, profileA]] as const) {
		const mergedOnce = mergeFlashcardsJson(left, right);
		const mergedTwice = mergeFlashcardsJson(Buffer.from(mergedOnce.mergedText), right);
		assert.equal(mergedTwice.mergedText, mergedOnce.mergedText);
		assert.equal(mergedTwice.addedOrUpdated, 0);
		fs.writeFileSync(file, mergedOnce.mergedText);

		const onDisk = disk();
		const p1Reviews = onDisk.reviews.filter((r: { propositionId: string }) => r.propositionId === p1);
		assert.equal(p1Reviews.length, 2, "both actual offline reviews remain preserved");
		assert.equal(p1Reviews.filter((r: { introduced: boolean }) => r.introduced).length, 1, "only earliest introduction stays flagged");
		assert.equal(p1Reviews.find((r: { introduced: boolean }) => r.introduced).requestId, "offline-a");
		assert.deepEqual(p1Reviews.find((r: { requestId: string }) => r.requestId === "offline-b").deckIds, []);
		assert.equal(onDisk.propositions[p1].firstReviewedAt, firstReview.at);
		assert.deepEqual(onDisk.propositions[p1].schedule, secondReview.after);

		const restart = plugin();
		const state = restart("get-state");
		// Negative counterexample: p1 (once) + p2 (distinct card) => newToday === 2, not 3.
		assert.ok(state.decks.every((d: { newToday: number }) => d.newToday === 2));
		assert.equal(state.statistics.activity.at(-1).count, 3, "activity still counts all 3 actual reviews");
		assert.equal(restart("next-review").ticket, null);
	}

	// Cross-day: if profile A introduced p1 yesterday and profile B offline-introduced p1 today,
	// today's daily limit must count 0 new cards for p1 (only p2 counts today).
	const yesterdayState = JSON.parse(profileA.toString("utf8"));
	yesterdayState.reviews[0].at -= 24 * 60 * 60 * 1000;
	yesterdayState.propositions[p1].firstReviewedAt = yesterdayState.reviews[0].at;
	const crossDay = mergeFlashcardsJson(profileB, Buffer.from(JSON.stringify(yesterdayState)));
	fs.writeFileSync(file, crossDay.mergedText);
	const crossRestart = plugin();
	assert.equal(disk().reviews.filter((r: { propositionId: string }) => r.propositionId === p1).length, 2);
	assert.ok(crossRestart("get-state").decks.every((d: { newToday: number }) => d.newToday === 1));

	// Interaction with legacy duplicate introduced flags on disk, archive stickiness, and solution reveals.
	const legacyDup = JSON.parse(profileB.toString("utf8"));
	legacyDup.reviews.push({ ...firstReview });
	fs.writeFileSync(file, JSON.stringify(legacyDup));
	assert.ok(plugin()("get-state").decks.every((d: { newToday: number }) => d.newToday === 2));

	const archivedA = JSON.parse(profileA.toString("utf8"));
	archivedA.propositions[p1].archived = true;
	archivedA.solutionReveals = [{ competencyId: "comp_a", at: firstReview.at }];
	const revealedB = JSON.parse(profileB.toString("utf8"));
	revealedB.solutionReveals = [{ competencyId: "comp_b", at: secondReview.at }];
	const combined = mergeFlashcardsJson(Buffer.from(JSON.stringify(archivedA)), Buffer.from(JSON.stringify(revealedB)));
	const parsed = JSON.parse(combined.mergedText);
	assert.equal(parsed.propositions[p1].archived, true);
	assert.equal(parsed.solutionReveals.length, 2);
	assert.equal(parsed.reviews.filter((r: { propositionId: string }) => r.propositionId === p1).length, 2);
	assert.equal(parsed.reviews.filter((r: { propositionId: string; introduced: boolean }) => r.propositionId === p1 && r.introduced).length, 1);
	assert.equal(mergeFlashcardsJson(Buffer.from(combined.mergedText), Buffer.from(JSON.stringify(revealedB))).mergedText, combined.mergedText);
});

it("learning Good steps advance once and persist across plugin restart", t => {
	let now = +new Date(2026, 0, 2, 12);
	t.mock.method(Date, "now", () => now);
	const call = plugin();
	const deckId = call("create-deck", { name: "Steps" }).decks[0].id;
	const { propositionId } = call("create-card", { name: "Fact", deckId, question: "Q?", answer: "A", requestId: "steps" });
	const first = call("next-review").ticket;
	assert.equal(first.propositionId, propositionId);
	call("reveal-review", { ticketId: first.id });
	call("rate-review", { ticketId: first.id, requestId: "again", rating: 1 });
	assert.equal(disk().propositions[propositionId].schedule.state, 1);
	now += 60_000;
	const second = call("next-review").ticket;
	assert.equal(second.propositionId, propositionId);
	call("reveal-review", { ticketId: second.id });
	call("rate-review", { ticketId: second.id, requestId: "good-1", rating: 3 });
	let schedule = disk().propositions[propositionId].schedule;
	assert.equal(schedule.state, 1);
	assert.equal(schedule.learning_steps, 1);
	assert.equal(schedule.due, now + 10 * 60_000);
	now += 10 * 60_000;
	const restarted = plugin();
	const third = restarted("next-review").ticket;
	assert.equal(third?.propositionId, propositionId);
	restarted("reveal-review", { ticketId: third.id });
	restarted("rate-review", { ticketId: third.id, requestId: "good-2", rating: 3 });
	schedule = disk().propositions[propositionId].schedule;
	assert.equal(schedule.state, 2);
	assert.equal(schedule.learning_steps, 0);
	assert.ok(schedule.dueDay);
});

it("merge replays recorded historical review snapshots without migrating schedules", async t => {
	const { mergeFlashcardsJson } = await import("../src/server/flashcard-backup.ts");
	let now = +new Date(2026, 0, 2, 12);
	t.mock.method(Date, "now", () => now);
	const call = plugin();
	const deckId = call("create-deck", { name: "History" }).decks[0].id;
	const { propositionId } = call("create-card", { name: "Fact", deckId, question: "Q?", answer: "A", requestId: "history" });
	const base = fs.readFileSync(file);
	const first = call("next-review").ticket;
	call("reveal-review", { ticketId: first.id });
	call("rate-review", { ticketId: first.id, requestId: "again", rating: 1 });
	now += 60_000;
	const second = call("next-review").ticket;
	call("reveal-review", { ticketId: second.id });
	call("rate-review", { ticketId: second.id, requestId: "good", rating: 3 });
	const legacy = disk();
	const goodReview = legacy.reviews.find((r: { requestId: string }) => r.requestId === "good");
	// Pre-fix Good graduated early and recorded state 2 in its after snapshot.
	const historicalAfter = {
		...goodReview.after, state: 2, learning_steps: 0, scheduled_days: 1,
		due: +new Date(2026, 0, 3, 4), dueDay: "2026-01-03",
	};
	goodReview.after = historicalAfter;
	legacy.propositions[propositionId].schedule = historicalAfter;
	legacy.propositions[propositionId].learningCueId = null;
	const legacyBytes = Buffer.from(JSON.stringify(legacy));
	const merged = JSON.parse(mergeFlashcardsJson(legacyBytes, base).mergedText);
	assert.deepEqual(merged.propositions[propositionId].schedule, historicalAfter);
	assert.equal(merged.reviews.length, 2);
	assert.deepEqual(merged.reviews.find((r: { requestId: string }) => r.requestId === "good").after, historicalAfter);
	assert.equal(mergeFlashcardsJson(Buffer.from(JSON.stringify(merged)), base).mergedText, JSON.stringify(merged));
});
