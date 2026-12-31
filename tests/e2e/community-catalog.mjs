// Run from the repository root. No app server, learner profile or public network.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { build } from "esbuild";
import postcss from "postcss";
import tailwind from "@tailwindcss/postcss";
import { chromium, webkit, devices, expect } from "@playwright/test";
import { readCommunityCatalog } from "../../src/server/community-plugin-catalog.ts";

const release = { version: "1.2.3", apiVersion: 1, minAppVersion: "0.8.0", publishedAt: "2026-01-01T00:00:00Z",
	tag: "v1.2.3", asset: "example.zip", sha256: "a".repeat(64) };
const entry = { id: "angles", name: "Angles", author: "Taylor", repository: "owner/angles",
	description: '<img src="https://invalid.example/image.png"> [link](https://invalid.example)', releases: [release] };
const screenshot = "https://raw.githubusercontent.com/owner/angles/main/demo.png";
const data = { schemaVersion: 1, plugins: [{ ...entry, categories: ["Science"], declaredAccess: ["Network"], screenshots: [screenshot] }, { ...entry, name: "Geometry", author: "Lee", id: "geometry", repository: "owner/geometry" }, { ...entry, id: "future", name: "Future", author: "Sam",
	releases: [{ ...release, apiVersion: 2 }] }] };

const bundle = await build({
	stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
		import { createRoot } from "react-dom/client";
		import { PluginsSection } from "./components/settings/plugins-section";
		window.operations = [];
		window.fetch = async (url, init) => {
			if (url !== "/api/plugins") throw new Error("Unexpected request");
			const body = JSON.parse(init.body);
			if (body.action === "browse") {
				window.lastSignal = init.signal;
				return Response.json(await window.catalogProbe());
			}
			window.operations.push(body);
			return Response.json({ ok: true });
		};
		createRoot(document.querySelector("main")).render(<PluginsSection />);
	` },
	define: { "process.env.NODE_ENV": '"production"', "process.env.LH_VERSION": '"test"' },
	bundle: true, write: false, jsx: "automatic",
	plugins: [{ name: "isolated-local-plugins", setup(builder) {
		// Bundle the actual icon normalizer without the unrelated Node-only coverage module.
		builder.onResolve({ filter: /^@\/src\/core$/ }, () => builder.resolve("./src/core/plugin-icon.ts", {
			kind: "import-statement", resolveDir: process.cwd(),
		}));
		builder.onResolve({ filter: /^@\/components\/plugins$/ }, args => ({ path: args.path, namespace: "fixture" }));
		builder.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ contents: `
			export const usePlugins = () => ({
				snapshot: { allowRollback: true, catalogAvailable: true, directory: "local", conflicts: [], plugins: [
					{ info: { origin: "community", id: "geometry", repository: "owner/geometry", revision: "b".repeat(64),
						previousVersion: "0.9.0", pluginDependencies: ["missing"], declaredAccess: ["Network"], observedCalls: ["events.on"],
						manifest: { name: "Geometry", version: "1.0.0" }, enabled: false, pausedBySafeMode: window.paused, error: window.geometryError } },
					{ info: { origin: "community", id: "local", manifest: { name: "Local" }, enabled: false } }
				] },
				manager: { reload: async () => {}, setEnabled: (id, value) => { window.localChange = [id, value]; } }
			});
		` }));
	} }],
});
const { css } = await postcss([tailwind()]).process(await readFile("app/globals.css", "utf8"), { from: "app/globals.css" });

for (const [engine, options] of [[chromium, { viewport: { width: 1366, height: 900 } }], [webkit, devices["iPad Mini"]]]) {
	const browser = await engine.launch(engine === chromium && process.platform === "win32" ? { channel: "chrome" } : {});
	try {
		const page = await browser.newPage(options);
		page.setDefaultTimeout(5000);
		const external = [];
		await page.route("**/*", route => { external.push(route.request().url()); return route.abort(); });
		await page.route("https://fixture.test/", route => route.fulfill({ contentType: "text/html", body: "<main></main>" }));
		await page.route("https://fixture.test/fonts/**", route => route.abort());
		await page.goto("https://fixture.test/");
		let calls = 0;
		const pending = Promise.withResolvers();
		await page.exposeFunction("catalogProbe", async () => {
			calls++;
			if (calls === 4) await pending.promise;
			if (calls === 2) throw new Error("offline");
			return readCommunityCatalog(true, new AbortController().signal, async () => Response.json(data));
		});
		await page.setContent('<meta name="viewport" content="width=device-width, initial-scale=1"><main style="max-width:560px;margin:auto"></main>');
		await page.addStyleTag({ content: css });
		await page.addScriptTag({ content: bundle.outputFiles[0].text });
		const button = name => page.getByRole("button", { name, exact: true });
		const press = locator => options.hasTouch ? locator.tap() : locator.click();
		const tab = name => page.getByRole("tab", { name, exact: true });
		await expect(tab("Installed")).toHaveAttribute("aria-selected", "true");
		await press(button("Favorite Geometry"));
		await press(page.getByLabel("Favorites only"));
		await expect(page.getByTestId("plugin-local")).toHaveCount(0);
		assert.ok(await page.evaluate(() => JSON.parse(localStorage.getItem("lh.plugin-favorites.v1")).includes("owner/geometry/geometry")));
		await press(tab("Community"));
		await expect(button("Browse catalog")).toBeVisible();
		assert.equal(calls, 0);
		await press(button("Browse catalog"));
		const panel = page.getByTestId("community-catalog");
		await expect(panel).toContainText("Requires plugin API 2");
		const search = panel.getByRole("searchbox");
		await panel.getByLabel("Category").selectOption("Science");
		await expect(panel.locator("summary")).toHaveCount(1);
		await panel.getByLabel("Category").selectOption("");
		await search.fill("tayLOR");
		await expect(panel.locator("summary")).toHaveCount(1);
		await press(panel.locator("summary"));
		await expect(panel.getByText(entry.description)).toBeVisible();
		await expect(panel.getByText("Source · github.com/owner/angles")).toBeVisible();
		await expect(panel.getByText("Version 1.2.3 · API 1 · Minimum LearnHarness 0.8.0")).toBeVisible();
		await expect(panel.locator("img, a, iframe, script")).toHaveCount(0);
		await expect(panel).toContainText("Declared access · Network");
		assert.deepEqual(external, []);
		await press(button("Load external screenshots"));
		await expect.poll(() => external.length).toBe(1);
		assert.equal(external.pop(), screenshot);
		await press(button("Install"));
		await expect(panel).toContainText("file and network access");
		await press(button("Cancel"));
		assert.deepEqual(await page.evaluate(() => window.operations), []);
		await press(button("Install"));
		await press(button("Confirm install"));
		await expect(panel).toContainText("Installed and disabled");
		assert.deepEqual(await page.evaluate(() => window.operations), [{
			action: "install", id: entry.id, repository: entry.repository, version: release.version, sha256: release.sha256,
		}]);
		assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
		await press(panel.locator("summary"));
		await expect(search).toHaveValue("tayLOR");
		await expect(panel.getByText(entry.description)).toBeHidden();
		await press(tab("Updates"));
		await expect(panel.locator("summary")).toHaveCount(1);
		await expect(panel).toContainText("1.0.0 → 1.2.3");
		await press(panel.locator("summary"));
		await expect(button("Favorite Geometry")).toHaveAttribute("aria-pressed", "true");
		await press(button("Update"));
		await press(button("Confirm update"));
		await expect(panel).toContainText("Restart LearnHarness");
		await page.evaluate(() => { window.geometryError = "Restart required: plugin package changed"; });
		await press(tab("Community"));
		await press(tab("Updates"));
		await expect(panel.locator("summary")).toContainText("Restart required: plugin package changed");
		await expect(panel).not.toContainText("Update available");
		await press(panel.locator("summary"));
		await expect(button("Update")).toHaveCount(0);
		await page.evaluate(() => { delete window.geometryError; window.paused = true; });
		await press(tab("Community"));
		await press(tab("Updates"));
		await press(panel.locator("summary"));
		await expect(button("Update")).toHaveCount(0);
		await expect(panel).toContainText("Keep disabled after restart");
		await page.evaluate(() => { delete window.paused; });
		assert.equal(calls, 1);
		await press(button("Turn off catalog"));
		await expect(search).toHaveCount(0);
		await press(button("Browse catalog"));
		await expect(panel.getByRole("alert")).toBeVisible();
		await press(tab("Installed"));
		await press(page.getByRole("switch", { name: "Enable Local" }));
		assert.deepEqual(await page.evaluate(() => window.localChange), ["local", true]);
		await press(button("Remove"));
		await expect(page.getByTestId("plugin-geometry")).toContainText("Your data stays");
		await press(button("Confirm remove"));
		assert.deepEqual(await page.evaluate(() => window.operations.slice(1)), [
			{ action: "update", id: "geometry", repository: "owner/geometry", version: release.version, sha256: release.sha256, revision: "b".repeat(64) },
			{ action: "remove", id: "geometry", repository: "owner/geometry", version: "1.0.0", revision: "b".repeat(64) },
		]);
		const diagnostics = page.getByTestId("diagnostics-geometry");
		await press(diagnostics.locator("summary"));
		for (const text of ["missing (missing)", "Network", "events.on", "Direct file and network access is not tracked"]) {
			await expect(diagnostics).toContainText(text);
		}
		await press(button("Restore version 0.9.0"));
		await press(button("Cancel"));
		assert.equal(await page.evaluate(() => window.operations.length), 3);
		await press(button("Restore version 0.9.0"));
		await press(button("Confirm rollback"));
		assert.deepEqual(await page.evaluate(() => window.operations.at(-1)), {
			action: "rollback", id: "geometry", repository: "owner/geometry", version: "0.9.0", revision: "b".repeat(64),
		});
		await press(tab("Community"));
		await press(button("Try again"));
		await expect(search).toHaveValue("");
		assert.equal(calls, 3);
		await press(button("Turn off catalog"));
		await press(button("Browse catalog"));
		await expect(panel.getByRole("status")).toHaveText("Loading catalog…");
		await press(button("Turn off catalog"));
		assert.equal(await page.evaluate(() => window.lastSignal.aborted), true);
		pending.resolve();
		await press(button("Browse catalog"));
		await expect(search).toBeVisible();
		assert.equal(calls, 5);
		await page.evaluate(() => { window.lh = { isRemoteMode: true }; });
		await search.fill("Taylor");
		await press(panel.locator("summary"));
		const remote = panel.getByRole("link", { name: "Open screenshot 1 in browser" });
		await expect(remote).toHaveAttribute("href", screenshot);
		await expect(remote).toHaveAttribute("target", "_blank");
		await expect(panel.locator("img")).toHaveCount(0);
		assert.deepEqual(external, []);
		console.log(engine.name(), page.viewportSize(), "touch", !!options.hasTouch, "OK");
	} finally { await browser.close(); }
}
