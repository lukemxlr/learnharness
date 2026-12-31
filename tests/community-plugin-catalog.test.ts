import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { catalogTreeDigest, publishCatalogFiles } from "../src/server/community-plugin-files.ts";
import { createHash } from "node:crypto";
import { zipSync, strToU8 } from "fflate";
import { verifyCommunityPluginPackage } from "../src/server/community-plugin-package.ts";
import { downloadSelectedRelease } from "../src/server/community-plugin-catalog.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { parseCommunityFeed } from "../src/core/community-catalog.ts";
import { readCommunityCatalog } from "../src/server/community-plugin-catalog.ts";
import { isCommunityCatalogEnabled } from "../src/server/plugins.ts";

const release = {
	version: "1.0.0", apiVersion: 1, minAppVersion: "0.8.0", publishedAt: "2026-10-10T00:00:00Z",
	tag: "v1.0.0", asset: "example.zip", sha256: "a".repeat(64),
};
const entry = {
	id: "example", name: "Example", author: "Example author", repository: "owner/example",
	description: "<img src='https://invalid.example/test'>", releases: [release],
};
const feed = (...plugins: unknown[]) => ({ schemaVersion: 1, plugins });
const parse = (data: unknown) => parseCommunityFeed(data, "0.9.0-beta.1", ["flashcards"]);

test("C10 keeps old listings and limits optional metadata and screenshot sources", () => {
	const screenshot = "https://raw.githubusercontent.com/owner/example/main/screen.png";
	const [row] = parse(feed({ ...entry, categories: ["Science"], declaredAccess: ["Network"],
		screenshots: [screenshot], releases: [release, { ...release, version: "2.0.0", tag: "v2.0.0" }] }));
	assert.deepEqual(row?.categories, ["Science"]);
	assert.deepEqual(row?.screenshots, [screenshot]);
	assert.deepEqual(row?.declaredAccess, ["Network"]);
	assert.deepEqual(row?.versions, ["2.0.0", "1.0.0"]);
	for (const url of ["http://localhost/x.png", "javascript:alert(1)", "https://raw.githubusercontent.com/other/example/main/x.png", "https://learnharness.ai.evil.test/x.jpg"]) {
		const [bad] = parse(feed({ ...entry, screenshots: [url], categories: ["X".repeat(200)] }));
		assert.equal(bad?.release?.version, release.version);
		assert.deepEqual(bad?.screenshots, []);
		assert.deepEqual(bad?.categories, []);
	}
	assert.deepEqual(parse(feed(entry))[0]?.declaredAccess, []);
});

test("catalog distinguishes compatible prerelease, future, API and empty listings, newest compatible first", () => {
	const matching = { ...release, version: "2.0.0", tag: "2.0.0", minAppVersion: "0.9.0" };
	const futureRelease = { ...release, version: "3.0.0", tag: "3.0.0", minAppVersion: "0.9.1" };
	const data = feed({ ...entry, releases: [futureRelease, matching, release] },
		{ ...entry, id: "future", releases: [futureRelease] },
		{ ...entry, id: "api", releases: [{ ...release, apiVersion: 2 }] },
		{ ...entry, id: "empty", releases: [] });
	const [ok, future, api, empty] = parse(data);
	assert.equal(ok?.release?.version, "2.0.0");
	assert.equal(ok?.reason, null);
	assert.match(future!.reason!, /0\.9\.1/);
	assert.match(api!.reason!, /API 2/);
	assert.match(empty!.reason!, /No release/);
	assert.equal(parseCommunityFeed(data, "0.9.1", [])[0]?.release?.version, "3.0.0");
});

test("rejects malformed, ambiguous or reserved catalog entries as a unit", () => {
	for (const bad of [null, { schemaVersion: 2, plugins: [] }, feed(entry, entry),
		feed({ ...entry, id: "flashcards" }), feed({ ...entry, repository: "https://invalid.example" }),
		feed({ ...entry, releases: [release, release] }), feed({ ...entry, author: " " }),
		...[{ tag: "other" }, { version: "01.0.0" }, { apiVersion: 0 }, { minAppVersion: "bad" },
			{ publishedAt: "2026-02-31T00:00:00Z" }, { asset: "../x.zip" }, { sha256: "" }]
			.map(change => feed({ ...entry, releases: [{ ...release, ...change }] }))]) {
		assert.throws(() => parse(bad));
	}
});

test("only explicit access reads one fixed feed and returns inert display data", async () => {
	let requests = 0;
	const fetcher: typeof fetch = async (url, init) => {
		requests++;
		assert.equal(url, "https://learnharness.ai/community-plugins.json");
		assert.equal(init?.credentials, "omit");
		assert.equal(init?.redirect, "error");
		assert.equal(init?.cache, "no-store");
		return Response.json(feed(entry));
	};
	const signal = new AbortController().signal;
	await assert.rejects(readCommunityCatalog(false, signal, fetcher));
	await assert.rejects(readCommunityCatalog(true, AbortSignal.abort(), fetcher));
	assert.equal(requests, 0);
	const [row] = await readCommunityCatalog(true, signal, fetcher);
	assert.equal(requests, 1);
	assert.equal(row?.description, entry.description);
	assert.deepEqual(row?.release, { version: "1.0.0", apiVersion: 1, minAppVersion: "0.8.0" });
});

test("offline, redirect, broken JSON and oversized responses fail without a second request", async () => {
	for (const response of [null, Response.redirect("https://invalid.example"), new Response("bad"),
		new Response("{}", { status: 503 }), new Response(" ".repeat(262145) + JSON.stringify(feed(entry))),
		new Response(JSON.stringify(feed(entry)), { headers: { "content-length": "262145" } })]) {
		let requests = 0;
		await assert.rejects(readCommunityCatalog(true, new AbortController().signal, async () => {
			requests++;
			if (!response) throw new Error("offline");
			return response;
		}));
		assert.equal(requests, 1);
	}
});

const manifest = { id: entry.id, name: entry.name, version: release.version, apiVersion: 1, minAppVersion: "0.8.0", main: "main.js" };
function archive(fields = {}, extra = {}) {
	return Buffer.from(zipSync({ "manifest.json": strToU8(JSON.stringify({ ...manifest, ...fields })), "main.js": strToU8("export {};"), ...extra }));
}
const digest = (zip: Buffer) => createHash("sha256").update(zip).digest("hex");
const zip = archive();
const selection = { id: entry.id, repository: entry.repository, ...release, sha256: digest(zip) };

test("only the chosen compatible release can be downloaded, including after a feed change", async () => {
	const urls: string[] = [];
	const fetcher: typeof fetch = async url => {
		urls.push(String(url));
		if (String(url).endsWith(".json")) return Response.json(feed({ ...entry, releases: [selection] }));
		return new Response(new Uint8Array(zip));
	};
	const signal = new AbortController().signal;
	for (const change of [{ repository: "owner/other" }, { sha256: release.sha256 }, { version: "2.0.0" }]) {
		await assert.rejects(downloadSelectedRelease({ ...selection, ...change }, signal, fetcher));
	}
	assert.equal(urls.length, 3);
	const result = await downloadSelectedRelease(selection, signal, fetcher);
	assert.deepEqual(result.zip, zip);
	assert.equal(urls.at(-1), "https://github.com/owner/example/releases/download/v1.0.0/example.zip");
});

test("reject changed bytes, unsafe archives, API and manifest discrepancies before publication", () => {
	const verify = (bytes: Buffer, sha256 = digest(bytes)) => verifyCommunityPluginPackage(bytes, { ...selection, sha256 }, "0.9.0-beta.1");
	assert.equal(verify(zip).size, 2);
	assert.throws(() => verify(Buffer.concat([zip, zip]), digest(zip)), /checksum/);
	for (const invalid of [Buffer.from("broken"), archive({ id: "other" }), archive({ apiVersion: 2 }),
		archive({ minAppVersion: "0.9.1" }), archive({ version: "1.1.0" }), archive({ main: "missing.js" }),
		archive({}, { "../escape": strToU8("x") }), archive({}, { "data/x": strToU8("x") }),
		archive({}, { "MAIN.js": strToU8("x") }), Buffer.alloc(16 * 1024 * 1024 + 1)]) {
		assert.throws(() => verify(invalid));
	}
});

test("release download refuses unapproved redirects and enforces a streaming byte limit", async () => {
	for (const response of [
		Response.redirect("https://invalid.example/package.zip"),
		new Response(new Uint8Array(16 * 1024 * 1024 + 1)),
	]) {
		let requests = 0;
		await assert.rejects(downloadSelectedRelease(selection, new AbortController().signal, async () => {
			requests++;
			return requests === 1 ? Response.json(feed({ ...entry, releases: [selection] })) : response;
		}), /Unexpected release asset host|exceeds the size limit/);
		assert.equal(requests, 2);
	}
});

test("a failed state commit restores the previous dist before returning", t => {
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-u62-"));
	t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
	const dist = path.join(directory, entry.id, "dist");
	fs.mkdirSync(dist, { recursive: true });
	const file = path.join(dist, "main.js");
	fs.writeFileSync(file, "previous");
	const tree = catalogTreeDigest(dist);
	assert.ok(tree);
	assert.throws(() => publishCatalogFiles(directory, entry.id, new Map([["main.js", Buffer.from("new")]]), () => {
		assert.equal(fs.readFileSync(file, "utf8"), "new");
		throw new Error("state write failed");
	}, tree), /state write failed/);
	assert.equal(catalogTreeDigest(dist), tree);
	assert.deepEqual(fs.readdirSync(directory), [entry.id]);
});

test("community catalog is enabled by default on desktop and authenticated web, disabled on unauthenticated web or when explicitly opted out", () => {
	assert.equal(isCommunityCatalogEnabled({}, false, false), true);
	assert.equal(isCommunityCatalogEnabled({}, true, true), true);
	assert.equal(isCommunityCatalogEnabled({}, true, false), false);
	assert.equal(isCommunityCatalogEnabled({ LH_COMMUNITY_CATALOG: "0" }, false, false), false);
	assert.equal(isCommunityCatalogEnabled({ LH_COMMUNITY_CATALOG: "0" }, true, true), false);
	assert.equal(isCommunityCatalogEnabled({ LH_COMMUNITY_CATALOG: "1" }, false, false), true);
});
