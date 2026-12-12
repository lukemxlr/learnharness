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

const { createLibraryFolder, computeLibraryUsageMap, deleteLibraryEntry, expandLibraryRefsToMaterialSources, LibraryValidationError, listLibrary, moveOrRenameLibraryEntry, resolveLibraryEntryById, uploadToLibrary } =
	await import("../src/server/library.ts");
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

	const stale = { chatIds: [], goalIds: [], examSimIds: [], totalRefs: 0 };
	await assert.rejects(
		deleteLibraryEntry(folder.id, { dataDir, expectedUsage: stale }),
		(error: unknown) => {
			assert.ok(error instanceof LibraryValidationError);
			assert.equal(error.statusCode, 409);
			assert.deepEqual(error.usage?.chatIds, [chat.id], "409 carries the current usage incl. descendant file reference");
			assert.deepEqual(error.usage?.goalIds, ["goal_a01"], "goal references the child file directly");
			assert.deepEqual(error.usage?.examSimIds, ["sim_a01"]);
			return true;
		},
	);
	assert.ok(resolveLibraryEntryById(file.id, dataDir), "file remains after refused deletion");
	assert.ok(resolveLibraryEntryById(folder.id, dataDir), "folder remains after refused deletion");

	const result = await deleteLibraryEntry(folder.id, {
		dataDir,
		expectedUsage: { chatIds: [chat.id], goalIds: ["goal_a01"], examSimIds: ["sim_a01"] },
	});
	assert.equal(result.deletedCount, 2);
	assert.deepEqual(result.usage.chatIds, [chat.id]);
	assert.deepEqual(result.usage.goalIds, ["goal_a01"]);
	assert.equal(resolveLibraryEntryById(file.id, dataDir), null);

	// Historical references stay intact; the missing source is marked, not silently dropped.
	assert.deepEqual(chats.getChat(chat.id)?.settings?.libraryAccess?.allowedIds, [file.id, file.id, folder.id]);
	assert.deepEqual(goals.getGoal("goal_a01")?.libraryRefs?.map((r) => r.id), [file.id]);
	assert.deepEqual(exams.getSimulation("sim_a01")?.sourceLibraryRefs?.map((r) => r.id), [folder.id, file.id]);
	const sources = expandLibraryRefsToMaterialSources([{ id: file.id, kind: "file", labelSnapshot: "Course/notes.md" }], dataDir);
	assert.match(sources[0]?.displayName ?? "", /removed from Library/);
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
		body: JSON.stringify({ expectedUsage: { chatIds: [], goalIds: [], examSimIds: [], totalRefs: 0 } }),
	}), ctx);
	assert.equal(staleRes.status, 409);
	const staleBody = await staleRes.json() as { error: string; usage?: { chatIds: string[] } };
	assert.deepEqual(staleBody.usage?.chatIds, [chat.id]);
	assert.ok(resolveLibraryEntryById(file.id, BOOT_DATA_DIR), "file remains after 409");

	const okRes = await DELETE(new Request("http://localhost/api/library/x", {
		method: "DELETE",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ expectedUsage: { chatIds: [chat.id], goalIds: ["goal_a01"], examSimIds: ["sim_a01"] } }),
	}), ctx);
	assert.equal(okRes.status, 200);
	assert.equal(resolveLibraryEntryById(file.id, BOOT_DATA_DIR), null);
});
