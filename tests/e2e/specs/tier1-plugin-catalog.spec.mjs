import { expect, test } from "@playwright/test";
import { bootStack, loginBrowser } from "../helpers/e2e-session.mjs";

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
