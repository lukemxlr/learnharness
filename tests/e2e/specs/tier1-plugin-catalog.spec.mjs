import { expect, test } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { bootStack, loginBrowser, prepareStack } from "../helpers/e2e-session.mjs";

test("C11: safe startup bypasses community code and allows explicit deactivation", async ({ page }) => {
	test.setTimeout(180_000);
	const stack = await prepareStack();
	try {
		const dir = stack.ctrl.dataDir;
		const dist = path.join(dir, "plugins", "example", "dist");
		fs.mkdirSync(dist, { recursive: true });
		fs.writeFileSync(path.join(dist, "manifest.json"), JSON.stringify({
			apiVersion: 1, id: "example", name: "Example", version: "1.0.0", minAppVersion: "0.4.1",
			main: "main.js", backend: "backend.cjs", pluginDependencies: ["missing"], declaredAccess: ["Network"],
		}));
		fs.writeFileSync(path.join(dist, "main.js"), "export function activate() {}");
		fs.writeFileSync(path.join(dist, "backend.cjs"), "require('node:fs').writeFileSync(__dirname + '/marker', 'ran')");
		const state = path.join(dir, "plugins-state.json");
		fs.writeFileSync(state, JSON.stringify({ version: 1, enabled: { example: true } }));
		await stack.ctrl.start({ extraEnv: { LH_PLUGIN_SAFE_MODE: "1", LH_COMMUNITY_CATALOG: "0" } });
		await loginBrowser(page, stack.baseUrl);
		await page.goto(stack.baseUrl + "/settings?section=plugins");
		await expect(page.getByText(/Community plugins are paused/)).toBeVisible();
		await expect(page.getByTestId("plugin-flashcards").getByRole("switch")).toBeEnabled();
		const card = page.getByTestId("plugin-example");
		await expect(card.getByRole("switch")).toBeDisabled();
		await card.locator("summary").click();
		await expect(card).toContainText("missing (missing)");
		await expect(card).toContainText("Declared access · Network");
		expect(JSON.parse(fs.readFileSync(state, "utf8")).enabled.example).toBe(true);
		await card.getByRole("button", { name: "Keep disabled after restart" }).click();
		await expect.poll(() => JSON.parse(fs.readFileSync(state, "utf8")).enabled.example).toBe(false);
		expect(fs.existsSync(path.join(dist, "marker"))).toBe(false);
	} finally {
		await stack.cleanup();
	}
});

test("C10: installed plugins, favorites and deep links work with the catalog disabled", async ({ page }) => {
	test.setTimeout(180_000);
	const stack = await bootStack({ startOptions: { extraEnv: { LH_COMMUNITY_CATALOG: "0" } } });
	try {
		const url = stack.baseUrl;
		await loginBrowser(page, url);
		const browse = [];
		page.on("request", r => {
			if (r.url() === url + "/api/plugins" && r.method() === "POST" && r.postDataJSON()?.action === "browse") browse.push(r.url());
		});
		const tab = name => page.getByRole("tab", { name, exact: true });
		await page.goto(url + "/settings?section=plugins");
		await expect(tab("Installed")).toHaveAttribute("aria-selected", "true");
		const card = page.getByTestId("plugin-flashcards");
		await expect(card).toBeVisible();
		const star = card.getByRole("button", { name: /Favorite / });
		await star.click();
		await expect(star).toHaveAttribute("aria-pressed", "true");
		await page.goto(url + "/settings?section=plugins");
		await expect(star).toHaveAttribute("aria-pressed", "true");
		await page.getByLabel("Favorites only").check();
		await expect(card).toBeVisible();
		await expect(page.getByTestId("plugin-drawing-pad")).toHaveCount(0);
		await page.getByLabel("Plugin origin").selectOption("community");
		await expect(card).toHaveCount(0);
		await tab("Installed").press("ArrowRight");
		await expect(tab("Core plugins")).toHaveAttribute("aria-selected", "true");
		await expect(card.getByRole("switch")).toBeEnabled();
		await tab("Community").click();
		await expect(page.getByText(/catalog is off on this server/)).toBeVisible();
		await expect(page.getByRole("button", { name: "Browse catalog" })).toHaveCount(0);
		await page.goto(url + "/settings?target=plugins.updates");
		await expect(tab("Updates")).toHaveAttribute("aria-selected", "true");
		await expect(page.getByText("Core plugins update with LearnHarness.")).toBeVisible();
		await page.goto(url + "/settings?target=plugins.community");
		await expect(tab("Community")).toHaveAttribute("aria-selected", "true");
		await page.goto(url + "/settings?section=core-plugins");
		await expect(tab("Core plugins")).toHaveAttribute("aria-selected", "true");
		await expect(card).toBeVisible();
		expect(browse).toHaveLength(0);
	} finally {
		await stack.cleanup();
	}
});
