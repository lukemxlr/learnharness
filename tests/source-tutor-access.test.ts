import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	authorizeFreshSourceTutorAccess,
	createLibraryAccessRefreshRunner,
	fetchFreshSourceMeta,
	isSourceTutorAccessAllowed,
} from "../components/source-access.ts";
import type { SessionLibraryAccess } from "../src/core/contracts/library.ts";
import type { SourceDocumentMetaOk } from "../src/core/source-references.ts";

const VERSION = "a".repeat(64);
const meta = (overrides: Partial<SourceDocumentMetaOk> = {}): SourceDocumentMetaOk => ({
	version: 1,
	status: "ok",
	sourceKind: "library_file",
	sourceId: "lib_f_abcdefgh",
	displayName: "library://notes/script.pdf",
	name: "script.pdf",
	mimeType: "application/pdf",
	versionHash: VERSION,
	unitKind: "pages",
	unitsTotal: 2,
	libraryAncestorIds: ["lib_f_abcdefgh", "lib_d_folder1234"],
	...overrides,
});

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (reason?: unknown) => void;
	const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
	return { promise, resolve, reject };
}

describe("fresh library access refresh runner", () => {
	it("fails closed on non-OK and rejected refreshes", async () => {
		const applied: Array<SessionLibraryAccess | undefined> = [];
		const nonOk = createLibraryAccessRefreshRunner({
			chatId: "chat_1",
			onAccess: (access) => applied.push(access),
			fetchImpl: async () => new Response(null, { status: 503 }),
		});
		assert.equal(await nonOk.refresh(), null);
		assert.deepEqual(applied, [undefined]);

		const rejectedApplied: Array<SessionLibraryAccess | undefined> = [];
		const rejected = createLibraryAccessRefreshRunner({
			chatId: "chat_1",
			onAccess: (access) => rejectedApplied.push(access),
			fetchImpl: async () => { throw new Error("offline"); },
		});
		assert.equal(await rejected.refresh(), null);
		assert.deepEqual(rejectedApplied, [undefined]);
	});

	it("rejects a completed grant when a newer refresh revokes it during metadata lookup", async () => {
		const granted = deferred<void>();
		const pending = deferred<SourceDocumentMetaOk>();
		let mode = "all";
		const runner = createLibraryAccessRefreshRunner({
			chatId: "chat_seq", onAccess: () => granted.resolve(),
			fetchImpl: async () => Response.json({ settings: { libraryAccess: { mode, allowedIds: [] } } }),
		});
		const older = authorizeFreshSourceTutorAccess({
			...meta(), refreshAccess: runner.refresh, fetchMeta: () => pending.promise,
		});
		await granted.promise;
		mode = "off";
		await runner.refresh();
		pending.resolve(meta());
		assert.equal(await older, false);
	});

	it("ignores late and stale responses so an older grant cannot overwrite a newer revocation", async () => {
		const first = deferred<Response>();
		const second = deferred<Response>();
		const signals: AbortSignal[] = [];
		const responses = [first.promise, second.promise];
		const applied: Array<SessionLibraryAccess | undefined> = [];
		const runner = createLibraryAccessRefreshRunner({
			chatId: "chat_seq",
			onAccess: (access) => applied.push(access),
			fetchImpl: async (_input, init) => {
				if (init?.signal) signals.push(init.signal);
				return responses.shift()!;
			},
		});
		const older = runner.refresh();
		const newer = runner.refresh();
		assert.equal(signals[0]?.aborted, true, "a newer refresh aborts the older request");
		second.resolve(Response.json({ settings: { libraryAccess: { mode: "off", allowedIds: [] } } }));
		assert.deepEqual(await newer, { mode: "off", allowedIds: [] });
		assert.deepEqual(applied, [{ mode: "off", allowedIds: [] }]);

		first.resolve(Response.json({ settings: { libraryAccess: { mode: "all", allowedIds: [] } } }));
		assert.equal(await older, null);
		assert.deepEqual(applied, [{ mode: "off", allowedIds: [] }], "the stale grant is never applied");
	});
});

describe("fresh document-related session authorization", () => {
	it("fetches fresh meta without cache and rejects invalid payloads", async () => {
		const urls: string[] = [];
		const found = await fetchFreshSourceMeta("library_file", "lib_f_abcdefgh", {
			fetchImpl: async (input, init) => {
				urls.push(String(input));
				assert.equal(init?.cache, "no-store");
				return Response.json(meta());
			},
		});
		assert.equal(found?.status, "ok");
		assert.match(urls[0]!, /^\/api\/sources\/document\?kind=library_file&id=lib_f_abcdefgh&meta=1$/);
		assert.equal(await fetchFreshSourceMeta("library_file", "lib_f_abcdefgh", { fetchImpl: async () => new Response(null, { status: 500 }) }), null);
		assert.equal(await fetchFreshSourceMeta("library_file", "lib_f_abcdefgh", { fetchImpl: async () => Response.json({ nope: true }) }), null);
		assert.equal(await fetchFreshSourceMeta("library_file", "lib_f_abcdefgh", { fetchImpl: async () => { throw new Error("offline"); } }), null);
	});

	it("requires the fresh access and current ancestors for this document, and fails closed when refresh fails", async () => {
		const libraryMeta = meta();
		assert.equal(isSourceTutorAccessAllowed({
			sourceKind: "library_file",
			sourceId: "lib_f_abcdefgh",
			versionHash: VERSION,
			access: { mode: "selected", allowedIds: ["lib_d_folder1234"] },
			meta: libraryMeta,
		}), true);
		assert.equal(isSourceTutorAccessAllowed({
			sourceKind: "library_file",
			sourceId: "lib_f_abcdefgh",
			versionHash: VERSION,
			access: { mode: "selected", allowedIds: ["lib_d_other12345"] },
			meta: libraryMeta,
		}), false);
		assert.equal(isSourceTutorAccessAllowed({
			sourceKind: "library_file",
			sourceId: "lib_f_abcdefgh",
			versionHash: VERSION,
			access: null,
			meta: libraryMeta,
		}), false);
		assert.equal(isSourceTutorAccessAllowed({
			sourceKind: "library_file",
			sourceId: "lib_f_abcdefgh",
			versionHash: "b".repeat(64),
			access: { mode: "all", allowedIds: [] },
			meta: libraryMeta,
		}), false);

		const attachmentMeta = meta({
			sourceKind: "attachment",
			sourceId: "d".repeat(64),
			libraryAncestorIds: undefined,
		});
		assert.equal(isSourceTutorAccessAllowed({
			sourceKind: "attachment",
			sourceId: "d".repeat(64),
			versionHash: VERSION,
			access: { mode: "off", allowedIds: [] },
			meta: attachmentMeta,
		}), true);
		assert.equal(isSourceTutorAccessAllowed({
			sourceKind: "attachment",
			sourceId: "d".repeat(64),
			versionHash: VERSION,
			access: null,
			meta: attachmentMeta,
		}), false, "a failed access refresh fails closed even for attachments");

		let metaFetched = 0;
		const authorized = await authorizeFreshSourceTutorAccess({
			sourceKind: "library_file",
			sourceId: "lib_f_abcdefgh",
			versionHash: VERSION,
			refreshAccess: async () => ({ mode: "selected", allowedIds: ["lib_d_folder1234"] }),
			fetchMeta: async () => { metaFetched++; return libraryMeta; },
		});
		assert.equal(authorized, true);
		assert.equal(metaFetched, 1);
		const failedRefresh = await authorizeFreshSourceTutorAccess({
			sourceKind: "library_file",
			sourceId: "lib_f_abcdefgh",
			versionHash: VERSION,
			refreshAccess: async () => null,
			fetchMeta: async () => libraryMeta,
		});
		assert.equal(failedRefresh, false);
		const failedMeta = await authorizeFreshSourceTutorAccess({
			sourceKind: "library_file",
			sourceId: "lib_f_abcdefgh",
			versionHash: VERSION,
			refreshAccess: async () => ({ mode: "all", allowedIds: [] }),
			fetchMeta: async () => null,
		});
		assert.equal(failedMeta, false);
	});
});
