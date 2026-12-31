import { expect, test } from "@playwright/test";
import { mkdirSync, readdirSync, renameSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { bootStack, loginBrowser } from "../helpers/e2e-session.mjs";

test("C08: native folder message, unavailable destination and browser retry", async ({ page }) => {
	test.setTimeout(180000);
	const stack = await bootStack({ startOptions: { ipc: true } });
	try {
		const url = stack.baseUrl;
		await loginBrowser(page, url);
		const endpoint = url + "/api/backups";
		const folder = join(stack.ctrl.rootDir, "Synced");
		const offline = folder + "-offline";
		mkdirSync(folder);
		const child = stack.ctrl.process;
		const reply = new Promise(resolve => {
			const receive = msg => {
				if (msg?.type === "lh:folder-result" && msg.id === 8) {
					child.off("message", receive);
					resolve(msg.ok);
				}
			};
			child.on("message", receive);
		});
		child.send({ type: "lh:backup-folder", id: 8, folder });
		expect(await reply).toBe(true);
		const created = await page.request.post(endpoint, { data: { includeLibrary: false } });
		expect(created.status()).toBe(201);
		const first = readdirSync(folder)[0];
		expect(first).toMatch(/manual_.*\.tar\.gz$/);
		const original = readFileSync(join(folder, first));
		renameSync(folder, offline);
		expect((await page.request.put(endpoint, { data: { action: "run" } })).ok()).toBe(true);
		await page.goto(url + "/settings?target=general.backup-plan");
		const panel = page.getByTestId("backup-folder");
		await expect(panel.getByRole("alert")).toContainText("Folder copy failed");
		await expect(panel.getByText("Change folder")).toHaveCount(0);
		renameSync(offline, folder);
		await panel.getByRole("button", { name: "Retry copy" }).click();
		await expect(panel.getByRole("alert")).toHaveCount(0);
		await expect(panel.getByRole("status")).toContainText("Saved locally");
		expect(readdirSync(folder)).toHaveLength(2);
		expect(readFileSync(join(folder, first)).equals(original)).toBe(true);
	} finally {
		await stack.cleanup();
	}
});
