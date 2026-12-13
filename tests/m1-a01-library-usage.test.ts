import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";
import type { MockExamSimulation } from "../src/core/contracts/exam-sim.ts";
import type { LearningGoal } from "../src/core/contracts/goals.ts";

// Isolate LH_DATA_DIR BEFORE dynamically importing config / store modules so real profiles are never touched.
const BOOT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-m1-a01-boot-"));
process.env.LH_DATA_DIR = BOOT_DATA_DIR;

const { createLibraryFolder, computeLibraryUsageMap, deleteLibraryEntry, expandLibraryRefsToMaterialSources, LibraryValidationError, listLibrary, moveOrRenameLibraryEntry, resolveLibraryEntryById, resolveSessionLibraryPolicy, uploadToLibrary } =
	await import("../src/server/library.ts");
const { migrateLegacyProfileToSqlite } = await import("../src/store/sqlite/migrate-legacy.ts");
const { createGoalsStore: createLegacyGoalsStore } = await import("../src/store/goals.ts");
const { createExamSimStore: createLegacyExamSimStore } = await import("../src/store/exam-sim.ts");
const { createSqliteChatStore } = await import("../src/store/sqlite/chats.ts");
const { createSqliteGoalsStore } = await import("../src/store/sqlite/goals.ts");
const { createSqliteExamSimStore } = await import("../src/store/sqlite/exam-sim.ts");
const { closeAllAppDbs, closeAppDb, getAppDb } = await import("../src/store/sqlite/db.ts");
const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
const { DELETE } = await import("../app/api/library/[id]/route.ts");

const createdDirs: string[] = [BOOT_DATA_DIR];
const bootstrappedDirs = new Set<string>();

function bootstrap(dir: string): void {
	if (bootstrappedDirs.has(dir)) return;
	const result = bootstrapProfileStorage(dir);
	assert.equal(result.ok, true, result.ok ? "" : `bootstrap failed (${result.code}): ${result.error}`);
	if (result.ok) result.lease.release();
	bootstrappedDirs.add(dir);
}

function makeDir(t: { after: (fn: () => void) => void }): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-m1-a01-"));
	createdDirs.push(dir);
	bootstrap(dir);
	t.after(() => { closeAppDb(dir); fs.rmSync(dir, { recursive: true, force: true }); });
	return dir;
}

after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	for (const dir of createdDirs) fs.rmSync(dir, { recursive: true, force: true });
});

function makeGoal(overrides: Partial<LearningGoal> & { id: string }): LearningGoal {
	return {
		id: overrides.id,
		kind: overrides.kind ?? "learning_goal",
		title: overrides.title ?? `Goal ${overrides.id}`,
		subject: overrides.subject ?? "Chemistry",
		status: overrides.status ?? "active",
		materials: overrides.materials ?? [],
		...(overrides.libraryRefs ? { libraryRefs: overrides.libraryRefs } : {}),
		scopeContract: overrides.scopeContract ?? {
			summary: "Chemistry scope",
			includedTopics: ["Redox reactions"],
			excludedTopics: [],
			permittedAids: [],
			sourceAnchors: [],
		},
		modules: overrides.modules ?? [],
		nodes: overrides.nodes ?? [],
		architectRounds: overrides.architectRounds ?? [],
		advisoryPivots: overrides.advisoryPivots ?? [],
		linkedSessionIds: overrides.linkedSessionIds ?? [],
		linkedExamSimIds: overrides.linkedExamSimIds ?? [],
		createdAt: overrides.createdAt ?? "2026-12-12T08:00:00.000Z",
		updatedAt: overrides.updatedAt ?? "2026-12-12T08:00:00.000Z",
	};
}

function makeSim(overrides: Partial<MockExamSimulation> & { id: string }): MockExamSimulation {
	return {
		id: overrides.id,
		title: overrides.title ?? `Mock Exam ${overrides.id}`,
		subject: overrides.subject ?? "Chemistry",
		sourceMode: overrides.sourceMode ?? "uploaded_docs",
		...(overrides.sourceLibraryRefs ? { sourceLibraryRefs: overrides.sourceLibraryRefs } : {}),
		status: overrides.status ?? "draft",
		durationMinutes: overrides.durationMinutes ?? 60,
		permittedAids: overrides.permittedAids ?? [],
		instructions: overrides.instructions ?? "Show all steps clearly.",
		tasks: overrides.tasks ?? [
			{ id: "t1", number: 1, title: "Redox", prompt: "Name the oxidation numbers.", maxPoints: 10, estimatedMinutes: 15, operators: ["derive"], competencyIds: ["comp_redox"] },
		],
		answers: overrides.answers ?? {},
		elapsedSeconds: overrides.elapsedSeconds ?? 0,
		createdAt: overrides.createdAt ?? "2026-12-12T09:00:00.000Z",
		updatedAt: overrides.updatedAt ?? "2026-12-12T09:00:00.000Z",
	};
}

/** Current per-entry expectation (what a delete dialog snapshots), built independently of delete internals. */
function expectedFor(dataDir: string, entryIds: string[]) {
	const map = computeLibraryUsageMap(dataDir);
	const out: Record<string, { chatIds: string[]; goalIds: string[]; examSimIds: string[] }> = {};
	for (const id of entryIds) {
		const u = map[id];
		out[id] = { chatIds: [...(u?.chatIds ?? [])], goalIds: [...(u?.goalIds ?? [])], examSimIds: [...(u?.examSimIds ?? [])] };
	}
	return out;
}

async function seedLinkedProfile(dataDir: string) {
	const folder = await createLibraryFolder({ name: "Course", dataDir });
	const { added: [file] } = await uploadToLibrary({
		dataDir, parentId: folder.id,
		files: [{ relativePath: "notes.md", bytes: Buffer.from("Redox notes") }],
	});
	assert.ok(file);

	const chats = createSqliteChatStore(dataDir);
	const chat = chats.createChat("Chemistry chat");
	chats.saveSettings(chat.id, { libraryAccess: { mode: "selected", allowedIds: [file.id, file.id, folder.id] } });

	const goals = createSqliteGoalsStore(dataDir);
	goals.saveGoal(makeGoal({
		id: "goal_a01",
		title: "Chemistry goal",
		libraryRefs: [{ id: file.id, kind: "file", labelSnapshot: "Course/notes.md" }],
	}));

	const exams = createSqliteExamSimStore(dataDir);
	exams.saveSimulation(makeSim({
		id: "sim_a01",
		title: "Chemistry mock exam",
		sourceLibraryRefs: [
			{ id: folder.id, kind: "folder", labelSnapshot: "Course" },
			{ id: file.id, kind: "file", labelSnapshot: "Course/notes.md" },
		],
	}));

	return { folder, file, chat, goals, chats, exams };
}

test("A01: usage comes from the SQLite stores only — legacy JSON remnants are ignored, each use counted once, titles included", async (t) => {
	const dataDir = makeDir(t);
	const { folder, file, chat } = await seedLinkedProfile(dataDir);

	// Contradictory legacy JSON remnants (migrated profile): they must NOT contribute.
	for (const [sub, name, body] of [
		["chats", "chat_jsononly.json", { settings: { libraryAccess: { allowedIds: [file.id] } } }],
		["goals", "goal_jsononly.json", { libraryRefs: [{ id: file.id, kind: "file" }] }],
		["exams-sim", "sim_jsononly.json", { sourceLibraryRefs: [{ id: folder.id, kind: "folder" }] }],
	] as const) {
		fs.mkdirSync(path.join(dataDir, sub), { recursive: true });
		fs.writeFileSync(path.join(dataDir, sub, name), JSON.stringify(body));
	}

	const map = computeLibraryUsageMap(dataDir);
	const fileUsage = map[file.id];
	assert.ok(fileUsage, "file usage present");
	assert.deepEqual(fileUsage.chatIds, [chat.id]);
	assert.deepEqual(fileUsage.goalIds, ["goal_a01"]);
	assert.deepEqual(fileUsage.examSimIds, ["sim_a01"]);
	assert.equal(fileUsage.totalRefs, 3);
	assert.equal(fileUsage.chatTitles?.[chat.id], "Chemistry chat");
	assert.equal(fileUsage.goalTitles?.["goal_a01"], "Chemistry goal");
	assert.equal(fileUsage.examSimTitles?.["sim_a01"], "Chemistry mock exam");

	const folderUsage = map[folder.id];
	assert.ok(folderUsage, "folder usage present");
	assert.deepEqual(folderUsage.chatIds, [chat.id]);
	assert.deepEqual(folderUsage.goalIds, []);
	assert.deepEqual(folderUsage.examSimIds, ["sim_a01"]);

	const allOwnerIds = Object.values(map).flatMap((u) => [...u.chatIds, ...u.goalIds, ...u.examSimIds]);
	assert.ok(!allOwnerIds.some((id) => id.includes("jsononly")), "no legacy JSON remnant owners");

	assert.equal(listLibrary({ dataDir, includeUsage: true }).usageById?.[file.id]?.totalRefs, 3);
});

test("A01: rename keeps usage on the stable ID; unlinking one place leaves the other references intact", async (t) => {
	const dataDir = makeDir(t);
	const { folder, file, chat, goals, chats } = await seedLinkedProfile(dataDir);

	await moveOrRenameLibraryEntry(folder.id, { name: "Renamed", dataDir });
	let map = computeLibraryUsageMap(dataDir);
	assert.deepEqual(map[file.id]?.goalIds, ["goal_a01"], "usage survives rename under the same ID");

	chats.saveSettings(chat.id, { libraryAccess: { mode: "selected", allowedIds: [] } });
	map = computeLibraryUsageMap(dataDir);
	assert.deepEqual(map[file.id]?.chatIds, []);
	assert.deepEqual(map[folder.id]?.chatIds, []);
	assert.deepEqual(map[file.id]?.goalIds, ["goal_a01"], "goal reference remains after chat unlink");
	assert.deepEqual(map[file.id]?.examSimIds, ["sim_a01"]);

	const goal = goals.getGoal("goal_a01");
	assert.ok(goal);
	goals.saveGoal({ ...goal, libraryRefs: [] });
	map = computeLibraryUsageMap(dataDir);
	assert.deepEqual(map[file.id]?.goalIds, []);
	assert.deepEqual(map[file.id]?.examSimIds, ["sim_a01"], "exam reference remains after goal unlink");
});

test("A01: folder deletion aggregates descendant usage, stale expectation is refused with 409 and the current usage, confirmed deletion keeps historical references marked missing", async (t) => {
	const dataDir = makeDir(t);
	const { folder, file, chat, goals, chats, exams } = await seedLinkedProfile(dataDir);

	await assert.rejects(
		deleteLibraryEntry(folder.id, { dataDir, expectedUsage: {} }),
		(error: unknown) => {
			assert.ok(error instanceof LibraryValidationError);
			assert.equal(error.statusCode, 409);
			assert.deepEqual(error.usage?.chatIds, [chat.id], "409 carries the current usage incl. descendant file reference");
			assert.deepEqual(error.usage?.goalIds, ["goal_a01"], "goal references the child file directly");
			assert.deepEqual(error.usage?.examSimIds, ["sim_a01"]);
			assert.deepEqual(error.usageByEntry?.[file.id]?.goalIds, ["goal_a01"], "409 carries the per-entry pairing");
			assert.deepEqual(error.usageByEntry?.[folder.id]?.examSimIds, ["sim_a01"]);
			return true;
		},
	);
	assert.ok(resolveLibraryEntryById(file.id, dataDir), "file remains after refused deletion");
	assert.ok(resolveLibraryEntryById(folder.id, dataDir), "folder remains after refused deletion");

	const result = await deleteLibraryEntry(folder.id, {
		dataDir,
		expectedUsage: expectedFor(dataDir, [folder.id, file.id]),
	});
	assert.equal(result.deletedCount, 2);
	assert.deepEqual(result.usage.chatIds, [chat.id]);
	assert.deepEqual(result.usage.goalIds, ["goal_a01"]);
	assert.equal(resolveLibraryEntryById(file.id, dataDir), null);

	// Reopening the owners: historical references stay intact, and expanding the
	// ACTUALLY STORED refs marks the missing source instead of silently dropping it.
	assert.deepEqual(chats.getChat(chat.id)?.settings?.libraryAccess?.allowedIds, [file.id, file.id, folder.id]);
	const storedGoalRefs = goals.getGoal("goal_a01");
	assert.deepEqual(storedGoalRefs?.libraryRefs?.map((r) => r.id), [file.id]);
	const storedSimRefs = exams.getSimulation("sim_a01");
	assert.deepEqual(storedSimRefs?.sourceLibraryRefs?.map((r) => r.id), [folder.id, file.id]);
	for (const refs of [storedGoalRefs?.libraryRefs ?? [], storedSimRefs?.sourceLibraryRefs ?? []]) {
		const sources = expandLibraryRefsToMaterialSources(refs, dataDir);
		assert.ok(sources.length > 0 && sources.every((s) => /removed from Library/.test(s.displayName)), `stored refs marked missing: ${sources.map((s) => s.displayName).join(" | ")}`);
	}
	const policy = resolveSessionLibraryPolicy(chats.getChat(chat.id)?.settings?.libraryAccess, dataDir);
	assert.deepEqual(policy.allowedPaths, [], "chat access no longer resolves to the deleted material");
});

test("A01: a corrupt stored record fails closed — usage computation throws and deletion keeps the file", async (t) => {
	const dataDir = makeDir(t);
	const { file } = await seedLinkedProfile(dataDir);

	getAppDb(dataDir).prepare("UPDATE goals SET payload_json = ? WHERE id = ?").run("not-json{", "goal_a01");
	assert.throws(() => computeLibraryUsageMap(dataDir));
	await assert.rejects(deleteLibraryEntry(file.id, { dataDir }));
	assert.ok(resolveLibraryEntryById(file.id, dataDir), "file remains when the usage check cannot be completed");
});

test("A01 route: DELETE answers 409 with the current usage on stale expectation and deletes on a matching expectation", async () => {
	bootstrap(BOOT_DATA_DIR);
	const { file, chat } = await seedLinkedProfile(BOOT_DATA_DIR);
	const ctx = { params: Promise.resolve({ id: file.id }) };

	const staleRes = await DELETE(new Request("http://localhost/api/library/x", {
		method: "DELETE",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ expectedUsage: {} }),
	}), ctx);
	assert.equal(staleRes.status, 409);
	const staleBody = await staleRes.json() as { error: string; usage?: { chatIds: string[] }; usageByEntry?: Record<string, { chatIds: string[] }> };
	assert.deepEqual(staleBody.usage?.chatIds, [chat.id]);
	assert.deepEqual(staleBody.usageByEntry?.[file.id]?.chatIds, [chat.id]);
	assert.ok(resolveLibraryEntryById(file.id, BOOT_DATA_DIR), "file remains after 409");

	const okRes = await DELETE(new Request("http://localhost/api/library/x", {
		method: "DELETE",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ expectedUsage: expectedFor(BOOT_DATA_DIR, [file.id]) }),
	}), ctx);
	assert.equal(okRes.status, 200);
	assert.equal(resolveLibraryEntryById(file.id, BOOT_DATA_DIR), null);
});

test("A01 B1: a new link at an already-listed place (another entry in the same folder) is noticed", async (t) => {
	const dataDir = makeDir(t);
	const folder = await createLibraryFolder({ name: "Course", dataDir });
	const { added } = await uploadToLibrary({
		dataDir, parentId: folder.id,
		files: [
			{ relativePath: "a.md", bytes: Buffer.from("A notes") },
			{ relativePath: "z.md", bytes: Buffer.from("Z notes") },
		],
	});
	const [aFile, zFile] = added;
	assert.ok(aFile && zFile);
	const chats = createSqliteChatStore(dataDir);
	const chat = chats.createChat("Chemistry chat");
	chats.saveSettings(chat.id, { libraryAccess: { mode: "selected", allowedIds: [aFile.id] } });

	const expectedAtDialogOpen = expectedFor(dataDir, [folder.id, aFile.id, zFile.id]);
	// Same chat (already shown in the dialog) gains the sibling file z.md.
	chats.saveSettings(chat.id, { libraryAccess: { mode: "selected", allowedIds: [aFile.id, zFile.id] } });

	await assert.rejects(
		deleteLibraryEntry(folder.id, { dataDir, expectedUsage: expectedAtDialogOpen }),
		(error: unknown) => {
			assert.ok(error instanceof LibraryValidationError);
			assert.equal(error.statusCode, 409);
			assert.deepEqual(error.usageByEntry?.[zFile.id]?.chatIds, [chat.id], "409 shows the new pairing on z.md");
			return true;
		},
	);
	assert.ok(resolveLibraryEntryById(zFile.id, dataDir), "z.md remains after the refused deletion");

	const result = await deleteLibraryEntry(folder.id, { dataDir, expectedUsage: expectedFor(dataDir, [folder.id, aFile.id, zFile.id]) });
	assert.equal(result.deletedCount, 3);
	assert.equal(resolveLibraryEntryById(zFile.id, dataDir), null);
});

test("A01 B2: malformed or expectation-less deletions of linked material are refused; bodyless unlinked deletion still works", async () => {
	// The route handler uses the default data dir (LH_DATA_DIR boot profile).
	const dataDir = BOOT_DATA_DIR;
	bootstrap(dataDir);
	const b2Folder = await createLibraryFolder({ name: "B2 Course", dataDir });
	const { added: [file] } = await uploadToLibrary({
		dataDir, parentId: b2Folder.id,
		files: [{ relativePath: "b2-notes.md", bytes: Buffer.from("B2 notes") }],
	});
	assert.ok(file);
	const b2Chats = createSqliteChatStore(dataDir);
	const b2Chat = b2Chats.createChat("B2 chat");
	b2Chats.saveSettings(b2Chat.id, { libraryAccess: { mode: "selected", allowedIds: [file.id] } });
	createSqliteGoalsStore(dataDir).saveGoal(makeGoal({
		id: "goal_b2", title: "B2 goal",
		libraryRefs: [{ id: file.id, kind: "file", labelSnapshot: "B2 Course/b2-notes.md" }],
	}));
	createSqliteExamSimStore(dataDir).saveSimulation(makeSim({
		id: "sim_b2", title: "B2 exam",
		sourceLibraryRefs: [{ id: file.id, kind: "file", labelSnapshot: "B2 Course/b2-notes.md" }],
	}));
	const { added: [free] } = await uploadToLibrary({ dataDir, files: [{ relativePath: "free.md", bytes: Buffer.from("Free notes") }] });
	assert.ok(free);
	const ctxFor = (id: string) => ({ params: Promise.resolve({ id }) });

	const malformed = await DELETE(new Request("http://localhost/api/library/x", {
		method: "DELETE", headers: { "Content-Type": "application/json" }, body: "{\"expectedUsage\":",
	}), ctxFor(file.id));
	assert.equal(malformed.status, 400);
	assert.ok(resolveLibraryEntryById(file.id, dataDir), "malformed body deletes nothing");

	const nullExpectation = await DELETE(new Request("http://localhost/api/library/x", {
		method: "DELETE", headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ expectedUsage: null }),
	}), ctxFor(file.id));
	assert.equal(nullExpectation.status, 400);
	assert.ok(resolveLibraryEntryById(file.id, dataDir), "null expectation deletes nothing");

	const bodylessLinked = await DELETE(new Request("http://localhost/api/library/x", { method: "DELETE" }), ctxFor(file.id));
	assert.equal(bodylessLinked.status, 409, "bodyless legacy request cannot delete linked material unconfirmed");
	const bodylessBody = await bodylessLinked.json() as { usage?: { totalRefs: number } };
	assert.equal(bodylessBody.usage?.totalRefs, 3);
	assert.ok(resolveLibraryEntryById(file.id, dataDir), "linked file remains after bodyless refusal");

	for (const body of ["   ", "{}", '{"other":true}', "consumed"]) {
		const request = new Request("http://localhost/api/library/x", { method: "DELETE", body });
		if (body === "consumed") await request.text();
		assert.equal((await DELETE(request, ctxFor(free.id))).status, 400, JSON.stringify(body));
		assert.ok(resolveLibraryEntryById(free.id, dataDir));
	}

	const bodylessFree = await DELETE(new Request("http://localhost/api/library/x", { method: "DELETE" }), ctxFor(free.id));
	assert.equal(bodylessFree.status, 200, "bodyless legacy request still deletes unlinked material");
	assert.equal(resolveLibraryEntryById(free.id, dataDir), null);
});

test("A01 B3: structurally corrupt reference fields fail closed instead of counting as unused", async (t) => {
	const corruptions: Array<{ name: string; apply: (dataDir: string, refs: { fileId: string }) => void }> = [
		{
			name: "chat allowedIds as a single string",
			apply: (dataDir, { fileId }) => {
				const chats = createSqliteChatStore(dataDir);
				const chat = chats.createChat("Corrupt chat");
				getAppDb(dataDir).prepare("UPDATE chats SET settings_json = ? WHERE id = ?")
					.run(JSON.stringify({ libraryAccess: { mode: "selected", allowedIds: fileId } }), chat.id);
			},
		},
		{
			name: "goal libraryRefs as an object",
			apply: (dataDir) => {
				const goal = createSqliteGoalsStore(dataDir).getGoal("goal_a01");
				assert.ok(goal);
				getAppDb(dataDir).prepare("UPDATE goals SET payload_json = ? WHERE id = ?")
					.run(JSON.stringify({ ...goal, libraryRefs: {} }), "goal_a01");
			},
		},
		{
			name: "exam sourceLibraryRefs item without a string id",
			apply: (dataDir) => {
				const sim = createSqliteExamSimStore(dataDir).getSimulation("sim_a01");
				assert.ok(sim);
				getAppDb(dataDir).prepare("UPDATE exam_simulations SET payload_json = ? WHERE id = ?")
					.run(JSON.stringify({ ...sim, sourceLibraryRefs: [{ id: 42, kind: "file" }] }), "sim_a01");
			},
		},
	];
	for (const corruption of corruptions) {
		const dataDir = makeDir(t);
		const { file } = await seedLinkedProfile(dataDir);
		corruption.apply(dataDir, { fileId: file.id });
		assert.throws(() => computeLibraryUsageMap(dataDir), Error, corruption.name);
		await assert.rejects(deleteLibraryEntry(file.id, { dataDir }), Error, corruption.name);
		assert.ok(resolveLibraryEntryById(file.id, dataDir), `${corruption.name}: file remains`);
	}
});

test("A01 W3: usage survives moving a multiply-linked file; the pre-move expectation still confirms deletion", async (t) => {
	const dataDir = makeDir(t);
	const { folder, file } = await seedLinkedProfile(dataDir);
	const expectedBeforeMove = expectedFor(dataDir, [file.id]);

	await moveOrRenameLibraryEntry(file.id, { name: "Moved notes.md", parentId: null, dataDir });
	const map = computeLibraryUsageMap(dataDir);
	assert.deepEqual(map[file.id]?.goalIds, ["goal_a01"], "usage unchanged after move (stable ID)");
	assert.deepEqual(map[file.id]?.examSimIds, ["sim_a01"]);

	const result = await deleteLibraryEntry(file.id, { dataDir, expectedUsage: expectedBeforeMove });
	assert.equal(result.deletedCount, 1);
	assert.ok(resolveLibraryEntryById(folder.id, dataDir), "folder itself was not deleted");
});

test("A01 W3: an isolated migrated profile — usage comes from the migrated SQLite records, later JSON edits are ignored", async (t) => {
	const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-m1-a01-migrated-"));
	createdDirs.push(dataDir);
	t.after(() => { closeAppDb(dataDir); fs.rmSync(dataDir, { recursive: true, force: true }); });

	// Legacy library files/catalog (library itself is not migrated).
	const folder = await createLibraryFolder({ name: "Course", dataDir });
	const { added: [file] } = await uploadToLibrary({
		dataDir, parentId: folder.id,
		files: [{ relativePath: "notes.md", bytes: Buffer.from("Migrated notes") }],
	});
	assert.ok(file);

	// Legacy JSON records written by the old JSON stores, before any SQLite exists.
	const legacyGoal = makeGoal({
		id: "goal_legacy",
		title: "Legacy Chemistry Goal",
		libraryRefs: [{ id: file.id, kind: "file", labelSnapshot: "Course/notes.md" }],
	});
	createLegacyGoalsStore(path.join(dataDir, "goals")).saveGoal(legacyGoal);
	createLegacyExamSimStore(path.join(dataDir, "exams-sim")).saveSimulation(makeSim({
		id: "sim_legacy",
		title: "Legacy Mock Exam",
		sourceLibraryRefs: [{ id: folder.id, kind: "folder", labelSnapshot: "Course" }],
	}));
	const legacyChat = {
		id: "chat_legacy",
		title: "Legacy Chemistry Chat",
		createdAt: "2026-12-01T08:00:00.000Z",
		updatedAt: "2026-12-01T09:00:00.000Z",
		messages: [],
		settings: { libraryAccess: { mode: "selected", allowedIds: [file.id] } },
	};
	fs.mkdirSync(path.join(dataDir, "chats"), { recursive: true });
	fs.writeFileSync(path.join(dataDir, "chats", "chat_legacy.json"), JSON.stringify(legacyChat));

	const migrated = migrateLegacyProfileToSqlite(dataDir);
	assert.equal(migrated.status, "migrated", JSON.stringify(migrated));
	bootstrap(dataDir);

	const map = computeLibraryUsageMap(dataDir);
	assert.deepEqual(map[file.id]?.chatIds, ["chat_legacy"]);
	assert.deepEqual(map[file.id]?.goalIds, ["goal_legacy"]);
	assert.deepEqual(map[folder.id]?.examSimIds, ["sim_legacy"]);
	assert.equal(map[file.id]?.chatTitles?.["chat_legacy"], "Legacy Chemistry Chat");

	// Contradictory edits to the leftover JSON must not change the SQLite truth.
	fs.writeFileSync(path.join(dataDir, "chats", "chat_legacy.json"), JSON.stringify({ ...legacyChat, settings: { libraryAccess: { mode: "selected", allowedIds: [] } } }));
	const after = computeLibraryUsageMap(dataDir);
	assert.deepEqual(after[file.id]?.chatIds, ["chat_legacy"], "JSON remnant edits are ignored after migration");
});

test("A01/M2: paused ambiguous legacy grants still count as chat usages, never as unused", async (t) => {
	const dataDir = makeDir(t);
	const { folder, file, chat, chats } = await seedLinkedProfile(dataDir);
	const { added: [paused] } = await uploadToLibrary({
		dataDir, parentId: folder.id,
		files: [{ relativePath: "paused.md", bytes: Buffer.from("Paused legacy notes") }],
	});
	assert.ok(paused);

	// Paused ambiguous grant: not in effective allowedIds, still linked via sync meta.
	chats.saveSettings(chat.id, {
		libraryAccess: { mode: "selected", allowedIds: [file.id] },
		goalLibrarySync: { syncedIds: [file.id], ambiguousIds: [paused.id] },
	});

	const map = computeLibraryUsageMap(dataDir);
	assert.deepEqual(map[paused.id]?.chatIds, [chat.id]);
	assert.equal(map[paused.id]?.totalRefs, 1);
});
