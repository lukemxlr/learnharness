import { expect, test } from "@playwright/test";
import { bootStack, loginBrowser } from "../helpers/e2e-session.mjs";

test("C06: tablet reset preserves desktop overrides and shared defaults", async ({ browser, page }) => {
	test.setTimeout(180000);
	const stack = await bootStack();
	const tablet = await browser.newContext({ viewport: { width: 820, height: 1180 }, hasTouch: true });
	try {
		const ipad = await tablet.newPage();
		const url = stack.baseUrl;
		const open = async (tab) => {
			await tab.goto(url + "/settings?target=appearance.device");
			await expect(tab.getByTestId("display-preview")).toBeVisible();
		};
		await loginBrowser(page, url);
		await loginBrowser(ipad, url);
		await open(page);
		const counts = async () => (await (await page.request.get(url + "/api/backups")).json()).current;
		const before = await counts();
		const written = page.waitForResponse((r) => r.request().method() === "PUT" && r.url().includes("/api/settings"));
		await page.getByTestId("display-density").selectOption("spacious");
		expect((await written).ok()).toBe(true);
		await open(ipad);
		await expect(ipad.getByTestId("display-density")).toHaveValue("spacious");
		const writes = [];
		for (const tab of [page, ipad]) {
			tab.on("request", (r) => {
				if (r.method() === "PUT" && r.url().includes("/api/settings")) writes.push(r.url());
			});
			await tab.getByRole("button", { name: "Only here", exact: true }).click();
		}
		await page.getByTestId("display-paper").selectOption("cool");
		await ipad.getByTestId("theme-card-rose-pine-dawn").click();
		await ipad.getByTestId("display-paper").selectOption("warm");
		await ipad.getByTestId("display-contrast").selectOption("high");
		await ipad.getByTestId("input-transcript-width").press("Home");
		await expect(ipad.getByTestId("display-preview")).toContainText("736px");
		await expect(ipad.locator("html")).toHaveClass(/light/);
		await expect(ipad.getByTestId("theme-import")).toBeDisabled();
		await expect(ipad.getByTestId("theme-export")).toBeEnabled();
		await ipad.emulateMedia({ colorScheme: "dark" });
		await ipad.getByTestId("display-colorMode").selectOption("system");
		await expect(ipad.locator("html")).toHaveClass(/dark/);
		await ipad.emulateMedia({ colorScheme: "light" });
		await expect(ipad.locator("html")).toHaveClass(/light/);
		await ipad.getByTestId("display-colorMode").selectOption("theme");
		await expect(page.locator("html")).toHaveClass(/dark/);
		await open(ipad);
		await expect(ipad.getByTestId("display-paper")).toHaveValue("warm");
		await expect(ipad.getByTestId("display-contrast")).toHaveValue("high");
		await expect(ipad.getByTestId("display-preview")).toContainText("736px");
		const changed = await page.request.put(url + "/api/settings/appearance", {
			data: { theme: "default", density: "compact" },
		});
		expect(changed.ok()).toBe(true);
		await ipad.getByRole("button", { name: "Reset this device" }).click();
		await expect(ipad.getByTestId("display-paper")).toHaveValue("theme");
		await expect(ipad.getByTestId("display-density")).toHaveValue("compact");
		await expect(ipad.locator("html")).toHaveClass(/dark/);
		await open(page);
		await expect(page.getByTestId("display-paper")).toHaveValue("cool");
		expect(writes).toEqual([]);
		// Shared preview must not inherit the local reading font. A system palette
		// can hide the actual selected custom theme while that file is removed.
		await ipad.evaluate(() => localStorage.setItem("lh.appearance.v1", JSON.stringify({ fontFamily: "Georgia" })));
		const custom = await page.request.put(url + "/api/settings/appearance", {data: {theme: "synth-dark", colorMode: "system"}});
		expect(custom.ok()).toBe(true);
		await open(ipad);
		await expect(ipad.locator("html")).toHaveClass(/light/);
		await ipad.getByRole("button", { name: "Shared", exact: true }).click();
		const preview = ipad.getByTestId("display-preview");
		expect(await preview.evaluate(el => getComputedStyle(el).getPropertyValue("--font-prose"))).not.toContain("Georgia");
		const fallback = ipad.waitForRequest(r => r.method() === "PUT" && r.url().endsWith("/api/settings/appearance"));
		await ipad.getByTestId("theme-remove-synth-dark").click();
		expect((await fallback).postDataJSON().theme).toBe("default");
		const after = await counts();
		for (const key of ["chats", "competencies", "evidenceEntries", "graphNodes", "goals"])
			expect(after[key]).toBe(before[key]);
	} finally {
		await tablet.close();
		await stack.cleanup();
	}
});
