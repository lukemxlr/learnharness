import assert from "node:assert/strict";
import test from "node:test";
import { aggregateUsageFor, libraryUsageRows } from "../components/library/study-library.tsx";
import type { LibraryEntry, LibraryUsageSummary } from "../src/core/contracts/library.ts";

function entry(overrides: Partial<LibraryEntry> & { id: string; relPath: string }): LibraryEntry {
	return {
		kind: "file",
		parentId: null,
		name: overrides.relPath.split("/").at(-1)!,
		createdAt: "2026-12-12T08:00:00.000Z",
		updatedAt: "2026-12-12T08:00:00.000Z",
		...overrides,
	};
}

test("A01 UI: folder usage aggregates descendant references, each place once, with titles and fallbacks", () => {
	const folder = entry({ id: "lib_d_folder01", kind: "folder", relPath: "Course" });
	const child = entry({ id: "lib_f_file00001", parentId: folder.id, relPath: "Course/notes.md" });
	const other = entry({ id: "lib_f_file00002", relPath: "other.md" });
	const empty: LibraryUsageSummary = { chatIds: [], goalIds: [], examSimIds: [], totalRefs: 0 };
	const usageById: Record<string, LibraryUsageSummary> = {
		[folder.id]: { ...empty, chatIds: ["chat_a"], chatTitles: { chat_a: "Chemistry chat" }, totalRefs: 1 },
		[child.id]: {
			chatIds: ["chat_a", "chat_b"],
			goalIds: ["goal_a"],
			examSimIds: ["sim_a"],
			goalTitles: { goal_a: "Chemistry goal" },
			totalRefs: 4,
		},
		[other.id]: { ...empty, goalIds: ["goal_other"], totalRefs: 1 },
	};

	const aggregated = aggregateUsageFor([folder, child, other], usageById, folder);
	assert.deepEqual(aggregated.chatIds, ["chat_a", "chat_b"], "chat linked to folder and child counts once");
	assert.deepEqual(aggregated.goalIds, ["goal_a"], "unrelated file usage not included");
	assert.deepEqual(aggregated.examSimIds, ["sim_a"]);
	assert.equal(aggregated.totalRefs, 4);

	assert.deepEqual(libraryUsageRows(aggregated).map((r) => r.label), [
		"Chat: Chemistry chat",
		"Chat: Untitled chat",
		"Study plan: Chemistry goal",
		"Practice exam: Untitled practice exam",
	]);

	const fileOnly = aggregateUsageFor([folder, child, other], usageById, child);
	assert.deepEqual(fileOnly.chatIds, ["chat_a", "chat_b"]);
	assert.equal(aggregateUsageFor([folder, child], undefined, folder).totalRefs, 0);
});
