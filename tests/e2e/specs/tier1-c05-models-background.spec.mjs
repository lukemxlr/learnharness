import { expect, test } from "@playwright/test";
import { bootStack, loginBrowser } from "../helpers/e2e-session.mjs";

test("C05: background task toggles, allowed providers, daily limits, favorites and honest usage overview", async ({ page }) => {
	test.setTimeout(180_000);
	const stack = await bootStack();
	try {
		await loginBrowser(page, stack.baseUrl);
		await page.goto(stack.baseUrl + "/chat/new");
		await page.getByRole("button", { name: "Settings", exact: true }).click();
		const dialog = page.getByTestId("settings-dialog");

		// Search in German for C05 provider allowlist / fallback controls
		await dialog.getByTestId("settings-search-input").fill("Ersatzmodelle");
		await dialog.getByTestId("settings-result-agent.allowed-providers").locator("button").first().click();

		// 1. Toggle automatic extraction & session maintenance off (and confirm dead examTools toggle is absent)
		const bgTasks = dialog.getByTestId("row-background-tasks");
		await expect(bgTasks).toBeVisible();
		await expect(bgTasks.getByTestId("toggle-bg-task-examtools")).toHaveCount(0);
		const extractionToggle = bgTasks.getByTestId("toggle-bg-task-extraction");
		await expect(extractionToggle).toHaveAttribute("aria-checked", "true");
		await extractionToggle.click();
		await expect(extractionToggle).toHaveAttribute("aria-checked", "false");
		const maintToggle = bgTasks.getByTestId("toggle-bg-task-sessionmaintenance");
		await expect(maintToggle).toHaveAttribute("aria-checked", "true");
		await maintToggle.click();
		await expect(maintToggle).toHaveAttribute("aria-checked", "false");

		// 2. Enable provider allowlist restriction and immediately toggle custom off + configure daily limits (concurrent write safety)
		const providersRow = dialog.getByTestId("row-allowed-providers");
		await expect(providersRow).toBeVisible();
		const restrictToggle = providersRow.getByTestId("toggle-restrict-background-providers");
		await restrictToggle.click();
		await expect(restrictToggle).toHaveAttribute("aria-checked", "true");
		const customChip = providersRow.getByTestId("allowed-provider-custom");
		await expect(customChip).toHaveAttribute("aria-checked", "true");

		// Verify role fallback controls: pdfReader has + Fallback, sideQuestion does NOT
		await dialog.getByTestId("role-models-toggle").click();
		await expect(dialog.getByTestId("role-add-fallback-pdfReader")).toBeVisible();
		await expect(dialog.getByTestId("role-add-fallback-sideQuestion")).toHaveCount(0);

		// Rapidly block custom provider while delaying its PUT, navigate away to General and back
		// before acknowledgement, then commit daily limits — verifies SettingsDialog-scoped agent queue!
		let delayedOnce = false;
		await page.route("**/api/settings/agent", async (route) => {
			if (route.request().method() === "PUT" && !delayedOnce) {
				delayedOnce = true;
				await new Promise((r) => setTimeout(r, 400));
			}
			await route.continue();
		});
		await customChip.click();
		await dialog.getByTestId("settings-nav-general").click();
		await dialog.getByTestId("settings-nav-agent").click();
		const callsInput = dialog.getByTestId("input-bg-daily-calls");
		await callsInput.fill("12");
		await callsInput.blur();
		const budgetInput = dialog.getByTestId("input-bg-daily-budget");
		await budgetInput.fill("2.5");
		await budgetInput.blur();
		await page.unroute("**/api/settings/agent");

		// 4. Star a favorite model in Main Tutor slot dropdown (MenuShell portals to document.body)
		await dialog.getByTestId("slot-model-strong").click();
		const slotMenu = page.getByTestId("slot-model-menu-strong");
		await expect(slotMenu).toBeVisible();
		const favBtn = slotMenu.locator('[data-testid^="model-fav-"]').first();
		await expect(favBtn).toBeVisible();
		await favBtn.click();
		await expect(favBtn).toHaveAttribute("aria-pressed", "true");
		await page.keyboard.press("Escape");

		// 5. Usage overview renders honest data (no fake USD)
		const usageRow = dialog.getByTestId("row-usage-overview");
		await expect(usageRow).toBeVisible();
		await expect(usageRow).toContainText("background calls");
		await expect(usageRow).toContainText("Known API:");

		// 6. Reload and confirm all C05 settings persisted cleanly
		await page.reload();
		await page.getByRole("button", { name: "Settings", exact: true }).click();
		const reloaded = page.getByTestId("settings-dialog");
		await reloaded.getByTestId("settings-search-input").fill("Tageslimit");
		await reloaded.getByTestId("settings-result-agent.daily-limits").locator("button").first().click();
		await expect(reloaded.getByTestId("toggle-bg-task-extraction")).toHaveAttribute("aria-checked", "false");
		await expect(reloaded.getByTestId("toggle-bg-task-sessionmaintenance")).toHaveAttribute("aria-checked", "false");
		await expect(reloaded.getByTestId("toggle-restrict-background-providers")).toHaveAttribute("aria-checked", "true");
		await expect(reloaded.getByTestId("allowed-provider-custom")).toHaveAttribute("aria-checked", "false");
		await expect(reloaded.getByTestId("input-bg-daily-calls")).toHaveValue("12");
		await expect(reloaded.getByTestId("input-bg-daily-budget")).toHaveValue("2.5");

		const settingsRes = await page.request.get(stack.baseUrl + "/api/settings");
		expect(settingsRes.ok()).toBe(true);
		const settingsJson = await settingsRes.json();
		expect(settingsJson.settings.models.favorites.length).toBeGreaterThanOrEqual(1);
		expect(settingsJson.settings.agent.backgroundPolicy.allowedProviders).not.toContain("custom");
		expect(settingsJson.settings.agent.backgroundPolicy.autoTasks.sessionMaintenance).toBe(false);
		expect(settingsJson.settings.agent.backgroundPolicy.dailyCallLimit).toBe(12);
		expect(settingsJson.settings.agent.backgroundPolicy.dailyApiBudgetUsd).toBe(2.5);
	} finally {
		await stack.cleanup();
	}
});
