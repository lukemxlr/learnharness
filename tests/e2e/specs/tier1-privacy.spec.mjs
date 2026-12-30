import { expect, test } from "@playwright/test";
import { bootStack, loginBrowser } from "../helpers/e2e-session.mjs";

test("C04: privacy inventory and explicit backup deletion", async ({ page }) => {
	test.setTimeout(180_000);
	const stack = await bootStack();
	try {
		await loginBrowser(page, stack.baseUrl);
		const url = stack.baseUrl + "/api/backups";
		const created = await page.request.post(url, { data: { includeLibrary: false } });
		expect(created.ok()).toBe(true);
		const { backup } = await created.json();
		const exists = async () => (await (await page.request.get(url)).json()).backups.some(b => b.id === backup.id);
		await page.goto(stack.baseUrl + "/chat/new");
		await page.getByRole("button", { name: "Settings", exact: true }).click();
		const dialog = page.getByTestId("settings-dialog");
		await dialog.getByTestId("settings-search-input").fill("Datenschutz");
		await dialog.getByTestId("settings-result-general.privacy").locator("button").first().click();
		const row = dialog.getByTestId("row-privacy");
		await expect(row).toContainText(".backups");
		await expect(row).toContainText("Profile sharing off");
		const remove = dialog.getByRole("button", { name: "Delete backup " + backup.id, exact: true });
		await remove.click();
		await expect(dialog.getByText(/Permanently delete this server backup/)).toBeVisible();
		await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
		expect(await exists()).toBe(true);
		await remove.click();
		await dialog.getByRole("button", { name: "Delete permanently" }).click();
		await expect.poll(exists).toBe(false);
		await expect(remove).toHaveCount(0);
	} finally {
		await stack.cleanup();
	}
});
