import { expect, test } from "@playwright/test";
import { bootStack, loginBrowser } from "../helpers/e2e-session.mjs";

test.setTimeout(180_000);

test("C01: natural-language search opens Flashcards daily limit without mutating it, supports favorites, recent changes, resets, and deep links", async ({ page }) => {
	const stack = await bootStack();
	try {
		await loginBrowser(page, stack.baseUrl);
		await page.goto(stack.baseUrl + "/chat/new");

		// Open Settings from the sidebar
		await page.getByRole("button", { name: "Settings", exact: true }).click();
		const dialog = page.getByTestId("settings-dialog");
		await expect(dialog).toBeVisible();

		// 1. When Flashcards is disabled, asking the German natural-language question routes
		//    safely to Core plugins without silently enabling or modifying anything.
		const search = dialog.getByTestId("settings-search-input");
		await search.fill("Wie ändere ich die tägliche Anzahl neuer Karteikarten?");
		const disabledHit = dialog.getByTestId("settings-result-plugin.flashcards.newPerDay");
		await expect(disabledHit).toBeVisible();
		await expect(disabledHit).toContainText("Plugin disabled");
		await disabledHit.locator("button").first().click();
		await expect(dialog.getByTestId("section-core-plugins")).toBeVisible();
		await expect(dialog.getByTestId("plugin-flashcards")).toBeVisible();

		// Enable Flashcards via API and reload so the plugin is active cleanly.
		const enableRes = await page.request.put(stack.baseUrl + "/api/plugins/flashcards", { data: { enabled: true } });
		expect(enableRes.ok()).toBe(true);
		await page.reload();
		await page.getByRole("button", { name: "Settings", exact: true }).click();
		await expect(dialog).toBeVisible();

		// 2. Exact C01 acceptance check: asking about the daily new cards limit opens the concrete
		//    Flashcards option directly and leaves its value unchanged (20).
		await search.fill("Wie ändere ich die tägliche Anzahl neuer Karteikarten?");
		const enabledHit = dialog.getByTestId("settings-result-plugin.flashcards.newPerDay");
		await expect(enabledHit).toBeVisible();
		await expect(enabledHit).not.toContainText("Plugin disabled");
		await search.press("Enter");

		const flashcardsSection = dialog.getByTestId("section-plugin-flashcards");
		await expect(flashcardsSection).toBeVisible();
		const newPerDayRow = flashcardsSection.locator('[data-plugin-setting="newPerDay"]');
		await expect(newPerDayRow).toBeVisible();
		const newPerDayInput = newPerDayRow.locator('input[type="number"]');
		await expect(newPerDayInput).toHaveValue("20");

		// 3. Edit Default new cards per day to 15, verify Recent tracking and Reset back to 20.
		await newPerDayInput.fill("15");
		await newPerDayInput.press("Enter");
		await expect(newPerDayInput).toHaveValue("15");
		const resetNewPerDay = newPerDayRow.getByTestId("setting-reset-plugin.flashcards.newPerDay");
		await expect(resetNewPerDay).toBeVisible();
		await dialog.getByTestId("settings-recent-toggle").click();
		await expect(dialog.getByTestId("settings-recent-list")).toContainText("Default new cards per day");
		await dialog.getByTestId("settings-result-plugin.flashcards.newPerDay").locator("button").first().click();
		await expect(newPerDayInput).toHaveValue("15");
		await resetNewPerDay.click();
		await expect(newPerDayInput).toHaveValue("20");

		// 4. Searching a nested advanced option automatically unfolds its disclosure without changing values.
		await search.fill("Wiederholungsintervall vor der Klausur");
		await expect(dialog.getByTestId("settings-result-study.refresh-sprint")).toBeVisible();
		await search.press("Enter");
		await expect(dialog.getByTestId("learner-row-refresh-sprint")).toBeVisible();

		// 5. Pin favorite + modify built-in setting + verify persistence across reload + single-option reset.
		await dialog.getByTestId("setting-fav-study.exam-timer").click();
		await expect(dialog.getByTestId("setting-fav-study.exam-timer")).toHaveAttribute("aria-pressed", "true");
		await dialog.getByTestId("default-exam-timer-untimed").click();
		await expect(dialog.getByTestId("default-exam-timer-untimed")).toHaveAttribute("aria-checked", "true");
		await expect(dialog.getByTestId("setting-reset-study.exam-timer")).toBeVisible();

		await page.reload();
		await page.getByRole("button", { name: "Settings", exact: true }).click();
		await expect(dialog).toBeVisible();
		await dialog.getByTestId("settings-favorites-toggle").click();
		await expect(dialog.getByTestId("settings-favorites-list")).toContainText("Practice exam timer");
		await dialog.getByTestId("settings-recent-toggle").click();
		await expect(dialog.getByTestId("settings-recent-list")).toContainText("Practice exam timer");
		await dialog.getByTestId("settings-result-study.exam-timer").locator("button").first().click();
		await expect(dialog.getByTestId("default-exam-timer-untimed")).toHaveAttribute("aria-checked", "true");
		await dialog.getByTestId("setting-reset-study.exam-timer").click();
		await expect(dialog.getByTestId("default-exam-timer-visible")).toHaveAttribute("aria-checked", "true");

		// 6. /settings deep-link opens directly on the requested option.
		await page.goto(stack.baseUrl + "/settings?target=appearance.prose-size");
		await expect(dialog).toBeVisible();
		await expect(dialog.getByTestId("row-prose-size")).toBeVisible();

		// 7. Direct entry point from learning area (/memory -> Review settings) remains intact.
		await page.goto(stack.baseUrl + "/memory");
		const reviewSettingsBtn = page.getByRole("button", { name: /Review settings|Study & Reviews|Settings/i }).first();
		await expect(reviewSettingsBtn).toBeVisible();
		await reviewSettingsBtn.click();
		await expect(dialog).toBeVisible();
	} finally {
		await stack.cleanup();
	}
});
