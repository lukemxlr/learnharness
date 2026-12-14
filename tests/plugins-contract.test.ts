import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parsePluginManifest } from "../src/core/plugins.ts";

const manifest = { apiVersion: 1, id: "example-plugin", name: "Example", version: "1.0.0", minAppVersion: "0.3.7", main: "main.js", backend: "backend.cjs", styles: "styles.css" };
describe("plugin package contract", () => {
	it("orders prerelease hosts below the corresponding final without lowering the numeric minimum", () => {
		const load = (app: string, minAppVersion: string) => parsePluginManifest({ ...manifest, minAppVersion }, manifest.id, app);
		for (const app of ["0.9.0-beta.1", "0.9.0-rc.1+build.007", "0.9.0-0", "0.9.0-01a.x-y"]) {
			assert.doesNotThrow(() => load(app, "0.8.99"));
			assert.throws(() => load(app, "0.9.0"), /Requires LearnHarness/);
			assert.throws(() => load(app, "0.9.1"), /Requires LearnHarness/);
		}
		for (const app of ["0.9.0", "0.9.0+build-1.007", "0.9.1-beta.1", "0.10.0-rc.2"]) {
			assert.doesNotThrow(() => load(app, "0.9.0"));
		}
		assert.throws(() => load("1.0.9007199254740992", "1.0.9007199254740993"), /Requires LearnHarness/);
	});
	it("rejects malformed hosts and keeps both manifest versions strictly numeric", () => {
		for (const app of ["", "v0.9.0", "0.9", "0.09.0", "0.9.0-", "0.9.0-rc.01", "0.9.0-a..b", "0.9.0-a_b", "0.9.0+", "0.9.0+a..b", "0.9.0+x+y", "0.9.0 beta", "0.9.0\n"]) {
			assert.throws(() => parsePluginManifest(manifest, manifest.id, app), /Invalid LearnHarness app version/, app);
		}
		for (const key of ["version", "minAppVersion"]) {
			for (const value of ["0.3.7-beta.1", "0.3.7+build", "0.03.7"]) {
				assert.throws(() => parsePluginManifest({ ...manifest, [key]: value }, manifest.id, "0.9.0"), /numeric/);
			}
		}
	});
	it("accepts frontend, backend, or combined packages, dropping unsupported fields", () => {
		assert.deepEqual(parsePluginManifest({ ...manifest, future: true }, "example-plugin", "0.3.7"), manifest);
		assert.equal(parsePluginManifest({ ...manifest, main: undefined, styles: undefined }, "example-plugin", "0.4.0").backend, "backend.cjs");
		assert.equal(parsePluginManifest({ ...manifest, backend: undefined }, "example-plugin", "1.0.0").main, "main.js");
	});
	it("refuses incompatible API/app versions before code executes", () => {
		assert.throws(() => parsePluginManifest({ ...manifest, apiVersion: 2 }, "example-plugin", "0.3.7"), /apiVersion/);
		assert.throws(() => parsePluginManifest(manifest, "example-plugin", "0.3.6"), /Requires/);
		assert.throws(() => parsePluginManifest({ ...manifest, minAppVersion: "0.4.0" }, "example-plugin", "0.3.99"), /Requires/);
		assert.doesNotThrow(() => parsePluginManifest(manifest, "example-plugin", "0.4.0"));
		assert.doesNotThrow(() => parsePluginManifest(manifest, "example-plugin", "1.0.0"));
	});
	it("rejects ambiguous identity, invalid types, and versions", () => {
		for (const bad of [null, [], {}, { ...manifest, id: "different" }, { ...manifest, version: "01.0.0" }, { ...manifest, name: " " }, { ...manifest, description: 4 }, { ...manifest, main: undefined, backend: undefined, styles: undefined }]) {
			assert.throws(() => parsePluginManifest(bad, "example-plugin", "0.3.7"));
		}
		assert.throws(() => parsePluginManifest(manifest, "../example-plugin", "0.3.7"));
	});
	it("keeps package entry files out of data, traversal, and absolute paths", () => {
		for (const main of ["../main.js", "data/main.js", "/main.js", "assets/main.js", "main.cjs", "main.js?x", ".env.js", "main\\x.js"]) {
			assert.throws(() => parsePluginManifest({ ...manifest, main }, "example-plugin", "0.3.7"));
		}
		assert.throws(() => parsePluginManifest({ ...manifest, backend: "backend.js" }, "example-plugin", "0.3.7"));
		assert.throws(() => parsePluginManifest({ ...manifest, main: undefined }, "example-plugin", "0.3.7"), /styles/);
	});
});
