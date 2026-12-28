import { expect, test } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { resolveRepoDir } from "../harness/server-controller.mjs";
import { bootStack, loginApi, loginBrowser, prepareStack } from "../helpers/e2e-session.mjs";
import { assertElementUnoccluded } from "../helpers/layout-assertions.mjs";
import { EXTREME_SPLIT_VIEWPORT, viewportContextOptions } from "../helpers/viewport-matrix.mjs";

test.setTimeout(120_000);

async function setPlugin(baseUrl, cookie, id, enabled) {
	const res = await fetch(baseUrl + "/api/plugins/" + id, {
		method: "PUT",
		headers: { Cookie: cookie, Origin: baseUrl, "Sec-Fetch-Site": "same-origin", "Content-Type": "application/json" },
		body: JSON.stringify({ enabled }),
	});
	expect(res.ok, id).toBeTruthy();
}

async function capture(page, name) {
	if (process.env.LH_E2E_ARTIFACTS_DIR) {
		await page.screenshot({ path: path.join(process.env.LH_E2E_ARTIFACTS_DIR, name + ".png") });
	}
}

test("A02: shortcuts survive reload and remain available in the drawer", async ({ page }) => {
	const stack = await bootStack();
	try {
		await loginBrowser(page, stack.baseUrl);
		const nav = page.getByRole("navigation", { name: "Learning workspace" });
		const areas = page.getByTestId("nav-all-areas");
		const dialog = page.getByRole("dialog", { name: "All areas", exact: true });
		const order = () => nav.locator("[data-area]").evaluateAll(nodes => nodes.map(n => n.dataset.area));
		const defaults = ["goals", "library", "flashcards", "progress"];
		await expect(areas).toBeVisible();
		await expect.poll(order).toEqual(defaults);
		await capture(page, "a02-history");
		await areas.click();
		await dialog.getByRole("button", { name: "Unpin Study Library" }).click();
		await dialog.getByRole("button", { name: "Pin Knowledge Graph" }).click();
		await dialog.getByRole("button", { name: "Move Knowledge Graph up" }).click();
		await page.keyboard.press("Escape");
		await expect(dialog).toBeHidden();
		await page.reload();
		await expect.poll(order).toEqual(["goals", "flashcards", "graph", "progress"]);
		await page.setViewportSize({ width: 507, height: 820 });
		await page.getByRole("button", { name: "Open menu" }).click();
		await areas.press("Enter");
		await expect(dialog).toBeVisible();
		await page.keyboard.press("Shift+Tab");
		await expect(dialog.getByRole("button", { name: "Restore defaults" })).toBeFocused();
		await page.keyboard.press("Tab");
		await expect(dialog.getByRole("button", { name: "Close all areas" })).toBeFocused();
		const unpin = dialog.getByRole("button", { name: "Unpin Knowledge Graph" });
		await unpin.press("Enter");
		await expect(dialog.getByRole("button", { name: "Pin Knowledge Graph" })).toBeFocused();
		await page.keyboard.press("Enter");
		await expect(unpin).toBeFocused();
		await page.keyboard.press("Shift+Tab");
		await expect(dialog.getByRole("button", { name: "Move Knowledge Graph up" })).toBeFocused();
		await page.keyboard.press("Enter");
		await expect(dialog.getByRole("button", { name: "Move Knowledge Graph up" })).toBeFocused();
		await capture(page, "a02-areas-507");
		await dialog.getByRole("button", { name: "Restore defaults" }).click();
		await dialog.getByRole("link", { name: "Knowledge Graph" }).click();
		await expect(page).toHaveURL(/\/graph$/);
		await expect(areas).toBeHidden();
		const search = page.getByRole("textbox", { name: "Search nodes" });
		const today = page.getByTestId("graph-open-dashboard");
		await expect(search).toBeVisible();
		for (const width of [507, 375, 820]) {
			await page.setViewportSize({ width, height: 820 });
			await assertElementUnoccluded(page, today);
			await assertElementUnoccluded(page, search);
			await search.click();
			await search.fill("Vector");
			await expect(search).toHaveValue("Vector");
			await expect.poll(() => search.evaluate(input => input.clientWidth >= input.scrollWidth)).toBe(true);
			if (width === 375) await capture(page, "a02-graph-search-375");
			await search.fill("");
			await search.blur();
			await assertElementUnoccluded(page, page.getByTestId("open-chain-table"));
			await assertElementUnoccluded(page, page.getByTestId("import-notes"));
			await capture(page, "a02-graph-" + width);
			await page.getByRole("button", { name: "Open menu" }).click();
			await expect(areas).toBeVisible();
			await expect.poll(order).toEqual(defaults);
			await page.keyboard.press("Escape");
			await expect(areas).toBeHidden();
		}
		await today.click();
		await expect(page).toHaveURL(/\/dashboard$/);
	} finally { await stack.cleanup(); }
});

test("A02: the menu and all graph controls fit the 320px split view", async ({ browser }) => {
	const stack = await bootStack();
	const context = await browser.newContext(viewportContextOptions(EXTREME_SPLIT_VIEWPORT));
	try {
		const page = await context.newPage();
		await loginBrowser(page, stack.baseUrl);
		await page.goto(stack.baseUrl + "/graph");
		const menu = page.getByTestId("sidebar-menu-trigger");
		const search = page.getByRole("textbox", { name: "Search nodes" });
		const settings = page.getByRole("button", { name: "Graph display settings" });
		await expect(search).toBeVisible();
		let right = 0;
		for (const item of [menu, page.getByTestId("graph-open-dashboard"), page.getByTestId("graph-folder-filter"),
			search, page.getByTestId("open-chain-table"), page.getByTestId("import-notes"), settings]) {
			await assertElementUnoccluded(page, item);
			const rect = await item.boundingBox();
			expect(rect.x).toBeGreaterThanOrEqual(right);
			expect(Math.min(rect.width, rect.height)).toBeGreaterThanOrEqual(44);
			right = rect.x + rect.width;
		}
		expect(right).toBeLessThanOrEqual(EXTREME_SPLIT_VIEWPORT.width);
		await capture(page, "a02-graph-320");
		await settings.tap();
		await expect(settings).toHaveAttribute("aria-expanded", "true");
		await settings.tap();
		await menu.tap();
		await expect(page.getByTestId("nav-all-areas")).toBeVisible();
	} finally {
		await context.close();
		await stack.cleanup();
	}
});

test("A02: active goals and history keep the same session through folder moves and archive", async ({ page }) => {
	const stack = await bootStack();
	try {
		const { cookie } = await loginApi(stack.baseUrl);
		async function api(path, body, method = "POST") {
			const res = await fetch(stack.baseUrl + path, { method, headers: { Cookie: cookie, "Content-Type": "application/json" }, body: JSON.stringify(body) });
			expect(res.ok, path).toBeTruthy();
			return res.json();
		}
		const { goal } = await api("/api/goals", { title: "Differentialrechnung", subject: "Mathematik", kind: "learning_goal" });
		const { chatId } = await api(`/api/goals/${goal.id}/sessions`, { mode: "teach", title: "Steigung am Punkt" });
		await loginBrowser(page, stack.baseUrl);
		const row = page.locator(`aside button[data-session-id="${chatId}"]`);
		await page.getByTestId("sidebar-add-folder").click();
		const name = page.getByTestId("sidebar-new-folder-row").locator("input");
		await name.fill("Analysis");
		await name.press("Enter");
		await expect(page.getByRole("button", { name: /folder Analysis/ })).toBeVisible();
		await row.locator("..").getByTestId("session-row-more").click();
		await page.getByTestId("ctx-move-folder").click();
		await page.getByTestId("session-context-menu").getByText("Analysis", { exact: true }).click();
		const placement = async () => {
			const { organization } = await api("/api/graph/sources", undefined, "GET");
			return organization.folders.find(f => f.id === organization.placements[chatId]?.folderId)?.name;
		};
		await expect.poll(placement).toBe("Analysis");
		await page.getByTestId("session-search").fill("Steigung");
		await page.getByTestId("kind-filter-teach").click();
		await expect(row).toHaveCount(1);
		await row.click();
		await expect(page).toHaveURL(stack.baseUrl + "/chat/" + chatId);
		const goals = page.getByTestId("sidebar-goals-tab");
		await goals.click();
		const link = page.getByTestId("sidebar-active-goals").getByRole("link", { name: /Differentialrechnung/ });
		await expect(link).toBeVisible();
		await capture(page, "a02-goals");
		await link.click();
		await expect(page).toHaveURL(stack.baseUrl + "/exams/" + goal.id);
		await page.getByRole("tab", { name: "Sessions (1)" }).click();
		await page.getByRole("tabpanel").locator(`a[href="/chat/${chatId}"]`).click();
		await expect(page).toHaveURL(stack.baseUrl + "/chat/" + chatId);
		await api("/api/goals/" + goal.id, { status: "archived" }, "PUT");
		await expect(link).toHaveCount(0);
		await expect(page.getByTestId("sidebar-active-goals")).toContainText("No active goals");
		await page.getByTestId("sidebar-sessions-tab").click();
		await expect(page.getByTestId("session-search")).toHaveValue("Steigung");
		await expect(page.getByTestId("kind-filter-teach")).toHaveAttribute("aria-pressed", "true");
		await expect(row).toHaveCount(1);
		expect(await placement()).toBe("Analysis");
		await goals.click();
		await page.keyboard.press("Control+Shift+f");
		await expect(page.getByTestId("session-search")).toBeFocused();
		await expect(page.getByTestId("session-search")).toHaveValue("Steigung");
	} finally { await stack.cleanup(); }
});

test("A02: new plugin actions start in All areas and only chosen shortcuts return", async ({ page }) => {
	const fixture = path.join(resolveRepoDir(), "plugins/ui-showcase/tests/surface-fixture.mjs");
	const { surfaceProofFixture } = await import(pathToFileURL(fixture).href);
	const stack = await prepareStack();
	try {
		const dir = path.join(stack.ctrl.dataDir, "plugins", surfaceProofFixture.id, "dist");
		fs.mkdirSync(dir, { recursive: true });
		for (const [file, text] of Object.entries(surfaceProofFixture.files)) {
			fs.writeFileSync(path.join(dir, file), text, { flag: "wx" });
		}
		await stack.ctrl.start();
		const { cookie } = await loginApi(stack.baseUrl);
		const toggle = enabled => setPlugin(stack.baseUrl, cookie, surfaceProofFixture.id, enabled);
		await toggle(true);
		await loginBrowser(page, stack.baseUrl);
		// The draft hosts plugin surfaces. Today has no surface boundary.
		await page.getByTestId("new-session").click();
		await expect(page).toHaveURL(/\/chat\/new$/);
		await expect(page.locator("[data-session-surface-region]")).toBeAttached();
		const shortcuts = page.locator('nav [data-plugin-action^="surface-proof/"]');
		const dialog = page.getByRole("dialog", { name: "All areas" });
		await page.getByTestId("nav-all-areas").click();
		const pin = dialog.getByRole("button", { name: "Pin Surface proof: evidence" });
		await expect(pin).toBeVisible();
		await expect(shortcuts).toHaveCount(0);
		await pin.click();
		await dialog.locator('[data-plugin-action="surface-proof/open"]').click();
		await expect(dialog).toBeHidden();
		await expect(page.locator('[data-surface-proof="surface"]')).toBeVisible();
		await expect(shortcuts).toHaveCount(1);
		await toggle(false);
		await expect(shortcuts).toHaveCount(0);
		await toggle(true);
		await expect(shortcuts).toHaveCount(1);
		await shortcuts.click();
		await expect(page).toHaveURL(/\/plugins\/surface-proof\/evidence$/);
	} finally { await stack.cleanup(); }
});

test("A02: switching Flashcards keeps exactly one shortcut in its chosen position", async ({ page }) => {
	const stack = await bootStack();
	try {
		const { cookie } = await loginApi(stack.baseUrl);
		await loginBrowser(page, stack.baseUrl);
		const cards = page.locator('nav [data-area="flashcards"]');
		await expect(cards).toContainText("Set up Flashcards");
		await page.getByTestId("nav-all-areas").click();
		await page.getByRole("button", { name: "Move Flashcards up" }).click();
		await page.keyboard.press("Escape");
		for (const enabled of [true, false, true]) {
			await setPlugin(stack.baseUrl, cookie, "flashcards", enabled);
			await page.reload();
			await expect(cards).toHaveCount(1);
			if (enabled) await expect(cards.locator('[data-plugin-action="flashcards/open-sidebar"]')).toBeVisible();
			else await expect(cards).toContainText("Set up Flashcards");
			await expect(page.locator("nav [data-area]").nth(1)).toHaveAttribute("data-area", "flashcards");
		}
		await page.getByTestId("nav-all-areas").click();
		const areas = page.getByRole("dialog", { name: "All areas" });
		await areas.getByRole("button", { name: "Unpin Flashcards" }).click();
		await areas.getByRole("button", { name: "Flashcards", exact: true }).click();
		await expect(areas).toBeHidden();
		await expect(page).toHaveURL(/\/plugins\/flashcards\/library$/);
		await expect(cards).toHaveCount(0);
	} finally { await stack.cleanup(); }
});
