import assert from "node:assert/strict";
import test from "node:test";
import { aggregateUsageFor, libraryUsageRows, usageByEntryFor } from "../components/library/study-library.tsx";
import { withRemovedLibraryMarking } from "../components/material-coverage-strip.tsx";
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

	// Rename/move robustness: aggregation follows parentId, not the (stale) relPath.
	const renamedFolder = { ...folder, relPath: "Renamed" };
	const renamedChild = { ...child, relPath: "Renamed/notes.md" };
	assert.deepEqual(aggregateUsageFor([renamedFolder, renamedChild, other], usageById, renamedFolder).chatIds, ["chat_a", "chat_b"]);

	// Per-entry expectation keeps the place<->entry pairing (B1).
	const byEntry = usageByEntryFor([folder, child, other], usageById, folder);
	assert.deepEqual(Object.keys(byEntry).sort(), [child.id, folder.id].sort());
	assert.deepEqual(byEntry[folder.id], { chatIds: ["chat_a"], goalIds: [], examSimIds: [] });
	assert.deepEqual(byEntry[child.id]?.chatIds, ["chat_a", "chat_b"]);
	assert.deepEqual(byEntry[child.id]?.examSimIds, ["sim_a"]);
});

test("A01 W2: coverage marking flags deleted library sources and leaves everything else untouched", () => {
	const coverage = [
		{
			sourceKind: "library_file" as const, sourceId: "lib_f_gone0001", displayName: "library://gone.pdf", format: "pdf",
			status: "partial_budget" as const, unitKind: "pages" as const, unitsTotal: 4, unitsIncluded: 2,
			charsTotal: 100, charsIncluded: 50, visualAssetsTotal: 0, visualAssetsInspected: 0, warnings: [],
		},
		{
			sourceKind: "attachment" as const, sourceId: "att_1", displayName: "upload.pdf", format: "pdf",
			status: "full" as const, unitKind: "pages" as const, unitsTotal: 2, unitsIncluded: 2,
			charsTotal: 10, charsIncluded: 10, visualAssetsTotal: 0, visualAssetsInspected: 0, warnings: [],
		},
	];
	const marked = withRemovedLibraryMarking(coverage, new Set(["lib_f_other001"]));
	assert.equal(marked?.[0]?.status, "unreadable");
	assert.match(marked?.[0]?.warnings.join(" ") ?? "", /Removed from Library/);
	assert.equal(marked?.[1]?.status, "full", "non-library sources untouched");
	assert.deepEqual(withRemovedLibraryMarking(coverage, null), coverage, "unknown catalog leaves entries untouched");
});
