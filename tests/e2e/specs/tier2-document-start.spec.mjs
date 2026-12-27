import { expect, test } from "@playwright/test";
import { bootStack, loginBrowser } from "../helpers/e2e-session.mjs";

test("Desktop sidebar keeps its width through hydration and auto-closes without motion", async ({ browser }) => {
	const stack = await bootStack();
	const page = await browser.newPage({ viewport: { width: 960, height: 900 }, userAgent: "Mozilla/5.0 Electron/40.0.0" });
	const errors = [];
	page.on("pageerror", error => errors.push(error.message));
	let release;
	const scripts = new Promise(resolve => { release = resolve; });
	try {
		await loginBrowser(page, stack.baseUrl);
		await page.addInitScript(() => { window.lh = { expandWindow() {} }; });
		await page.route("**/_next/static/chunks/*.js*", async route => {
			await scripts;
			await route.continue();
		});
		await page.goto(stack.baseUrl + "/dashboard", { waitUntil: "commit" });
		const rail = page.locator(".study-sidebar");
		await expect(page.locator("[data-sidebar-boot] .study-sidebar")).toBeVisible();
		const width = await rail.evaluate(node => node.getBoundingClientRect().width);
		expect(width).toBeGreaterThan(0);
		release();
		await expect(page.locator("[data-sidebar-boot]")).toHaveCount(0);
		expect(await rail.evaluate(node => node.getBoundingClientRect().width)).toBe(width);
		await page.getByLabel("Close sidebar", { exact: true }).click();
		await expect(rail).toHaveCSS("width", "0px");
		await page.getByLabel("Open sidebar", { exact: true }).first().click();
		await expect(rail).toHaveCSS("width", width + "px");
		await page.setViewportSize({ width: 927, height: 900 });
		await expect(rail).toHaveAttribute("aria-hidden", "true");
		await expect(rail).toHaveCSS("transition-duration", "0s");
		await expect(page.getByTestId("sidebar-menu-trigger").first()).toHaveCSS("transition-duration", "0s");
		await expect(rail).toHaveCSS("width", "0px");
		expect(errors).toEqual([]);
	} finally {
		release();
		await page.close();
		await stack.cleanup();
	}
});

test("Late plugin assets and events wait for input after a cancelled departure", async ({ page }) => {
	const stack = await bootStack();
	const errors = [];
	page.on("pageerror", error => errors.push(error.message));
	let release;
	const response = new Promise(resolve => { release = resolve; });
	try {
		await loginBrowser(page, stack.baseUrl);
		await page.route("**/api/plugins", async route => {
			await response;
			await route.continue();
		});
		const catalog = page.waitForRequest("**/api/plugins");
		await page.goto(stack.baseUrl + "/dashboard");
		await catalog;
		await page.evaluate(() => {
			window.dispatchEvent(new Event("beforeunload"));
			window.dispatchEvent(new Event("pointerdown"));
			window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
		});
		const loaded = page.waitForResponse("**/api/plugins");
		release();
		await loaded;
		await page.evaluate(() => window.dispatchEvent(new Event("lh:document-resumed")));
		// Exceed the former two-second recovery timer without a trusted interaction.
		await page.waitForTimeout(2500);
		expect(await page.evaluate(() => window.__lhLeaving)).toBe(true);
		const assets = page.locator('script[src="/plugin-loader.js"],link[href*="/api/plugins/"]');
		await expect(assets).toHaveCount(0);
		const channel = page.waitForRequest("**/api/events");
		await page.keyboard.press("Shift");
		await channel;
		await expect(page.locator('link[href*="/api/plugins/drawing-pad/"]')).toHaveCount(1);
		await expect(page.locator('script[src="/plugin-loader.js"]')).toHaveCount(1);
		expect(errors).toEqual([]);
	} finally {
		release();
		await page.close();
		await stack.cleanup();
	}
});
