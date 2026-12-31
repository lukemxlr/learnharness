import { expect, test } from "@playwright/test";
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bootStack, loginBrowser } from "../helpers/e2e-session.mjs";

test("C09: selective previews for saved and uploaded backups, cancel and apply", async ({ page }) => {
	test.setTimeout(180000);
	const stack = await bootStack({ seedProfile: false });
	try {
		const url = stack.baseUrl;
		await loginBrowser(page, url);
		const dir = stack.ctrl.dataDir;
		const prompt = join(dir, "prompts", "example.md");
		const graph = join(dir, "graph", "nodes.jsonl");
		for (const name of ["prompts", "graph"]) mkdirSync(join(dir, name), { recursive: true });
		writeFileSync(prompt, "C09");
		writeFileSync(graph, JSON.stringify({ id: "n1", label: "C09" }) + "\n");
		const response = await page.request.post(url + "/api/backups", { data: { includeLibrary: false } });
		expect(response.ok()).toBe(true);
		const { backup } = await response.json();
		unlinkSync(prompt);
		unlinkSync(graph);
		await page.goto(url + "/settings?target=general.backups");
		await page.getByTestId("backup-restore-" + backup.id).click();
		const row = page.getByTestId("backup-snapshot-row").filter({ has: page.getByTestId("backup-confirm-restore-" + backup.id) });
		const scope = row.getByRole("combobox", { name: "Restore scope" });
		await scope.selectOption("library");
		await expect(page.getByTestId("backup-error")).toContainText("excludes Study Library");
		await expect(page.getByTestId("backup-confirm-restore-" + backup.id)).toBeDisabled();
		await scope.selectOption("learning");
		await expect(row.getByRole("status")).toContainText("linked Study Library");
		await row.getByRole("button", { name: "Cancel", exact: true }).click();
		expect(existsSync(graph)).toBe(false);
		expect((await (await page.request.get(url + "/api/backups")).json()).backups).toHaveLength(1);
		await page.getByTestId("row-backups").locator('input[type="file"]').setInputFiles(join(dir, ".backups", backup.id + ".tar.gz"));
		const panel = page.getByTestId("backup-file-preview");
		await panel.getByRole("combobox").selectOption("templates");
		await expect(panel.getByRole("status")).toContainText("1 prompts");
		await page.getByTestId("backup-file-apply").click();
		await expect.poll(() => existsSync(prompt)).toBe(true);
		expect(readFileSync(prompt, "utf8")).toBe("C09");
		expect(existsSync(graph)).toBe(false);
	} finally {
		await stack.cleanup();
	}
});
