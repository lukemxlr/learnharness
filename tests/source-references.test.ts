import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	collectSourceExcerptsFromMessages,
	collectSourceReferences,
	evaluateSourceMeta,
	evaluateSourceReference,
	findExcerptHighlight,
	isLibrarySourceAllowed,
	parseSourceReferenceHref,
	serializeSourceReference,
	sourceAvailabilityStatus,
	type SourceDocumentMetaOk,
	type SourceDocumentSnapshot,
	type SourceExcerpt,
} from "../src/core/source-references.ts";

const VERSION = "a".repeat(64);
const excerpt = (overrides: Partial<SourceExcerpt> = {}): SourceExcerpt => ({
	version: 1,
	id: "src_0123456789abcdef",
	sourceKind: "library_file",
	sourceId: "lib_f_abcdefgh",
	displayName: "library://notes/script.pdf",
	mimeType: "application/pdf",
	versionHash: VERSION,
	unit: "page",
	page: 2,
	charStart: 0,
	charEnd: 19,
	text: "Energy is conserved",
	...overrides,
});

type MetaFixture = SourceDocumentMetaOk & { unitKind: NonNullable<SourceDocumentMetaOk["unitKind"]>; unitsTotal: number };
const meta = (overrides: Partial<MetaFixture> = {}): MetaFixture => ({
	version: 1,
	status: "ok",
	sourceKind: "library_file",
	sourceId: "lib_f_abcdefgh",
	displayName: "library://notes/script.pdf",
	name: "script.pdf",
	mimeType: "application/pdf",
	versionHash: VERSION,
	unitKind: "pages",
	unitsTotal: 3,
	libraryAncestorIds: ["lib_f_abcdefgh", "lib_d_folder1234"],
	...overrides,
});

const snapshot = (overrides: Partial<SourceDocumentSnapshot> = {}): SourceDocumentSnapshot => ({
	...meta(),
	text: "",
	pages: [
		{ page: 1, text: "Introduction" },
		{ page: 2, text: "Energy is conserved in a closed system." },
		{ page: 3, text: "Entropy always increases." },
	],
	warnings: [],
	...overrides,
});

describe("source reference codec", () => {
	it("round-trips a canonical source link and rejects malformed links", () => {
		const link = serializeSourceReference("src_0123456789abcdef");
		assert.equal(link, "[Source](lh-source://v1/src_0123456789abcdef)");
		assert.deepEqual(parseSourceReferenceHref("lh-source://v1/src_0123456789abcdef"), {
			version: 1,
			excerptId: "src_0123456789abcdef",
		});
		for (const bad of [
			"lh-source://v2/src_0123456789abcdef",
			"lh-source://v1/not-an-id",
			"lh-source://v1/src_0123456789abcdef?x=1",
			"lh-source://v1/src_0123456789abcdef#x",
			"lh-source://user@v1/src_0123456789abcdef",
			"https://example.com/src_0123456789abcdef",
		]) assert.equal(parseSourceReferenceHref(bad), null, bad);
	});

	it("collects only canonical source links from markdown", () => {
		const good = serializeSourceReference("src_0123456789abcdef");
		const text = `Claim ${good} and [bad](lh-source://v1/src_nope) plus [web](https://example.com).`;
		const found = collectSourceReferences(text);
		assert.equal(found.length, 1);
		assert.equal(found[0]!.reference.excerptId, "src_0123456789abcdef");
		assert.equal(text.slice(found[0]!.start, found[0]!.end), good);
	});

	it("collects only excerpts from successful read_material_pages results", () => {
		const receipts = collectSourceExcerptsFromMessages([
			{ role: "toolResult", toolName: "read_material_pages", isError: false, details: { sourceExcerpts: [excerpt()] } },
			{ role: "toolResult", toolName: "search_study_material", details: { sourceExcerpts: [excerpt({ id: "src_aaaaaaaaaaaaaaaa" })] } },
			{ role: "toolResult", toolName: "read_material_pages", isError: true, details: { sourceExcerpts: [excerpt({ id: "src_bbbbbbbbbbbbbbbb" })] } },
			{ role: "assistant", details: { sourceExcerpts: [excerpt({ id: "src_cccccccccccccccc" })] } },
			{ role: "toolResult", toolName: "read_material_pages", details: { sourceExcerpts: [excerpt(), { ...excerpt(), id: "bad" }] } },
		] as never);
		assert.deepEqual(receipts.map((item) => item.id), ["src_0123456789abcdef"]);
	});
});

describe("source access and availability statuses", () => {
	it("matches a file or any ancestor folder grant and never widens", () => {
		const ancestors = ["lib_f_abcdefgh", "lib_d_folder1234"];
		assert.equal(isLibrarySourceAllowed({ mode: "all", allowedIds: [] }, ancestors), true);
		assert.equal(isLibrarySourceAllowed({ mode: "off", allowedIds: ancestors }, ancestors), false);
		assert.equal(isLibrarySourceAllowed({ mode: "selected", allowedIds: ["lib_d_folder1234"] }, ancestors), true);
		assert.equal(isLibrarySourceAllowed({ mode: "selected", allowedIds: ["lib_f_abcdefgh"] }, ancestors), true);
		assert.equal(isLibrarySourceAllowed({ mode: "selected", allowedIds: ["lib_d_other12345"] }, ancestors), false);
		assert.equal(isLibrarySourceAllowed({ mode: "selected", allowedIds: [] }, ancestors), false);
		assert.equal(isLibrarySourceAllowed(undefined, ancestors), false);
	});

	it("keeps unread, read, unreadable and revoked distinct", () => {
		assert.equal(sourceAvailabilityStatus({ readable: true, allowed: true, hasReadExcerpt: false }), "unread");
		assert.equal(sourceAvailabilityStatus({ readable: true, allowed: true, hasReadExcerpt: true }), "read");
		assert.equal(sourceAvailabilityStatus({ readable: true, allowed: false, hasReadExcerpt: true }), "revoked");
		assert.equal(sourceAvailabilityStatus({ readable: false, allowed: true, hasReadExcerpt: true }), "unreadable");
		assert.equal(sourceAvailabilityStatus({ readable: false, allowed: false, hasReadExcerpt: false }), "unreadable");
	});
});

describe("excerpt highlight resolution", () => {
	it("highlights an exact page passage and records the known page", () => {
		assert.deepEqual(findExcerptHighlight(snapshot(), excerpt()), {
			status: "exact",
			page: 2,
			start: 0,
			end: 19,
			text: "Energy is conserved",
		});
		assert.equal("page" in findExcerptHighlight({
			...snapshot(),
			text: "Energy is conserved in a closed system.",
			pages: undefined,
		}, excerpt({ unit: "text", page: undefined, charEnd: 19 }))!, false);
	});

	it("keeps page-less text traceable by exact offsets or a unique occurrence", () => {
		const doc = snapshot({ text: "Opening. Energy is conserved in a closed system. Closing.", pages: undefined });
		const byOffset = findExcerptHighlight(doc, excerpt({ unit: "text", page: undefined, charStart: 9, charEnd: 28 }));
		assert.deepEqual(byOffset, { status: "exact", start: 9, end: 28, text: "Energy is conserved" });
		const shifted = findExcerptHighlight(doc, excerpt({ unit: "text", page: undefined, charStart: 999, charEnd: 1018 }));
		assert.deepEqual(shifted, { status: "exact", start: 9, end: 28, text: "Energy is conserved" });
	});

	it("never guesses when the passage occurs more than once and offsets do not match", () => {
		const doc = snapshot({
			text: "Repeat me. Repeat me.",
			pages: undefined,
		});
		assert.deepEqual(findExcerptHighlight(doc, excerpt({ unit: "text", page: undefined, charStart: 500, charEnd: 509, text: "Repeat me" })), {
			status: "ambiguous",
		});
		assert.deepEqual(findExcerptHighlight(doc, excerpt({ unit: "text", page: undefined, charStart: 0, charEnd: 9, text: "Repeat me" })), {
			status: "exact",
			start: 0,
			end: 9,
			text: "Repeat me",
		});
		const pageDoc = snapshot({ pages: [{ page: 1, text: "A B A. A" }] });
		assert.deepEqual(findExcerptHighlight(pageDoc, excerpt({ page: 1, charStart: 99, charEnd: 100, text: "A" })), { status: "ambiguous" });
	});

	it("reports not found instead of a fabricated highlight", () => {
		assert.deepEqual(findExcerptHighlight(snapshot(), excerpt({ text: "Missing sentence" })), { status: "not_found" });
		assert.deepEqual(findExcerptHighlight(snapshot(), excerpt({ page: 9 })), { status: "not_found" });
		assert.deepEqual(findExcerptHighlight(snapshot(), excerpt({ charEnd: 0, text: "" })), { status: "not_found" });
	});

	it("never verifies an unreadable visual PDF page", () => {
		const result = evaluateSourceReference({
			excerpt: excerpt({ visual: true, text: "" }), meta: meta(),
			snapshot: snapshot({ pages: [{ page: 2, text: "", classification: "unreadable" }] }),
			access: { mode: "all", allowedIds: [] },
		});
		assert.equal(result.status, "unreadable");
		assert.equal(result.canUseTutor, false);
		assert.equal(result.match, null);
	});

	it("highlights a visual image excerpt without inventing a page number", () => {
		const imageDoc = snapshot({
			unitKind: "images",
			unitsTotal: 1,
			visual: true,
			pages: [{ page: 1, text: "", classification: "image", visual: true }],
		});
		const imageExcerpt = excerpt({ unit: "image", page: undefined, charStart: 0, charEnd: 0, text: "", visual: true, mimeType: "image/png" });
		assert.deepEqual(findExcerptHighlight(imageDoc, imageExcerpt), {
			status: "exact",
			start: 0,
			end: 0,
			text: "",
			visual: true,
		});
		const visualPage = excerpt({ unit: "page", page: 3, charStart: 0, charEnd: 0, text: "", visual: true });
		assert.deepEqual(findExcerptHighlight(snapshot({ pages: [{ page: 2, text: "Text" }, { page: 3, text: "", classification: "scanned_image", visual: true }] }), visualPage), {
			status: "exact",
			page: 3,
			start: 0,
			end: 0,
			text: "",
			visual: true,
		});
	});
});

describe("source reference evaluation", () => {
	it("is ready with an exact highlight when readable, permitted and version-matched", () => {
		const result = evaluateSourceReference({
			excerpt: excerpt(),
			meta: meta(),
			snapshot: snapshot(),
			access: { mode: "selected", allowedIds: ["lib_f_abcdefgh"] },
		});
		assert.equal(result.status, "ready");
		assert.equal(result.accessStatus, "allowed");
		assert.equal(result.readability, "ok");
		assert.equal(result.canReadLocally, true);
		assert.equal(result.canUseTutor, true);
		assert.equal(result.match?.status, "exact");
	});

	it("uses the snapshot version and ancestors even when the passage text is unchanged", () => {
		const input = { excerpt: excerpt(), meta: meta(), access: { mode: "selected" as const, allowedIds: ["lib_d_folder1234"] } };
		const changed = evaluateSourceReference({ ...input, snapshot: snapshot({ versionHash: "b".repeat(64) }) });
		assert.equal(changed.status, "version_changed");
		assert.equal(changed.match, null);
		const moved = evaluateSourceReference({ ...input, snapshot: snapshot({ libraryAncestorIds: ["lib_f_abcdefgh"] }) });
		assert.equal(moved.status, "revoked");
		assert.equal(moved.canUseTutor, false);
	});

	it("reports a version change, opens the current version locally without highlight, and keeps tutor actions off", () => {
		const result = evaluateSourceReference({
			excerpt: excerpt(),
			meta: meta({ versionHash: "b".repeat(64) }),
			snapshot: snapshot({ versionHash: "b".repeat(64) }),
			access: { mode: "all", allowedIds: [] },
		});
		assert.equal(result.status, "version_changed");
		assert.equal(result.readability, "version_changed");
		assert.equal(result.canReadLocally, true);
		assert.equal(result.canUseTutor, false);
		assert.equal(result.match, null);
		assert.match(result.message, /current version/i);
		assert.match(result.message, /no highlight/i);
	});

	it("distinguishes revoked tutor access from unreadable files while local reading stays possible", () => {
		const revoked = evaluateSourceReference({
			excerpt: excerpt(),
			meta: meta(),
			snapshot: snapshot(),
			access: { mode: "off", allowedIds: [] },
		});
		assert.equal(revoked.status, "revoked");
		assert.equal(revoked.accessStatus, "revoked");
		assert.equal(revoked.readability, "ok");
		assert.equal(revoked.canReadLocally, true);
		assert.equal(revoked.canUseTutor, false);
		assert.equal(revoked.match?.status, "exact");

		const unreadable = evaluateSourceReference({
			excerpt: excerpt(),
			meta: { version: 1, status: "missing", sourceKind: "library_file", sourceId: "lib_f_abcdefgh", reason: "File not found" },
			snapshot: null,
			access: { mode: "all", allowedIds: [] },
		});
		assert.equal(unreadable.status, "unreadable");
		assert.equal(unreadable.readability, "unreadable");
		assert.equal(unreadable.canReadLocally, false);
		assert.equal(unreadable.canUseTutor, false);
	});

	it("shows ambiguity and missing passages without a highlight", () => {
		const doc = snapshot({ pages: [{ page: 2, text: "X X" }] });
		const ambiguous = evaluateSourceReference({
			excerpt: excerpt({ text: "X", charStart: 50, charEnd: 51 }),
			meta: meta(),
			snapshot: doc,
			access: { mode: "all", allowedIds: [] },
		});
		assert.equal(ambiguous.status, "ambiguous");
		assert.equal(ambiguous.match?.status, "ambiguous");
		assert.equal(ambiguous.canReadLocally, true);
		const missing = evaluateSourceReference({
			excerpt: excerpt({ text: "Nowhere" }),
			meta: meta(),
			snapshot: snapshot(),
			access: { mode: "all", allowedIds: [] },
		});
		assert.equal(missing.status, "not_found");
	});

	it("evaluates metadata-only previews without inventing a highlight", () => {
		const ready = evaluateSourceMeta({ excerpt: excerpt(), meta: meta(), access: { mode: "all", allowedIds: [] } });
		assert.equal(ready.status, "ready");
		assert.equal(ready.match, null);
		const revoked = evaluateSourceMeta({ excerpt: excerpt(), meta: meta(), access: { mode: "selected", allowedIds: [] } });
		assert.equal(revoked.status, "revoked");
		assert.equal(revoked.canUseTutor, false);
		const changed = evaluateSourceMeta({ excerpt: excerpt(), meta: meta({ versionHash: "c".repeat(64) }), access: { mode: "all", allowedIds: [] } });
		assert.equal(changed.status, "version_changed");
		assert.equal(changed.canReadLocally, true);
		assert.equal(changed.canUseTutor, false);
		assert.match(changed.message, /current version/i);
		const missing = evaluateSourceMeta({ excerpt: excerpt(), meta: null, access: { mode: "all", allowedIds: [] } });
		assert.equal(missing.status, "unreadable");
	});

	it("keeps standalone reading unrestricted and allows attachments", () => {
		const standalone = evaluateSourceMeta({ excerpt: excerpt(), meta: meta(), access: undefined, sessionContext: false });
		assert.equal(standalone.status, "ready");
		const attachment = evaluateSourceMeta({
			excerpt: excerpt({ sourceKind: "attachment", sourceId: "d".repeat(64) }),
			meta: meta({ sourceKind: "attachment", sourceId: "d".repeat(64), libraryAncestorIds: undefined }),
			access: { mode: "off", allowedIds: [] },
		});
		assert.equal(attachment.status, "ready");
	});
});
