import { expect, test } from "@playwright/test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bootStack, loginBrowser } from "../helpers/e2e-session.mjs";

test("C07: scheduled archive, missed startup, retention and update backup IPC", async ({ page }) => {
	test.setTimeout(240000);
	const stack = await bootStack();
	try {
		const url = stack.baseUrl;
		await loginBrowser(page, url);
		const inventory = async () => await (await page.request.get(url + "/api/backups")).json();
		await page.goto(url + "/settings?target=general.backup-plan");
		const plan = page.getByTestId("row-backup-plan");
		const frequency = plan.getByRole("combobox", { name: "Schedule" });
		await expect(frequency).toHaveValue("daily");
		await expect(plan.getByLabel("Keep automatic archives")).toHaveValue("7");
		await expect(plan.getByRole("checkbox")).not.toBeChecked();
		await expect(page.getByTestId("row-backups").getByRole("checkbox", { name: /Include Study Library/ })).toBeChecked();
		await frequency.selectOption("weekly");
		await plan.getByLabel("Keep automatic archives").fill("2");
		await plan.getByRole("button", { name: "Save schedule" }).click();
		await expect.poll(async () => (await inventory()).plan.frequency).toBe("weekly");
		await plan.getByRole("button", { name: "Run saved plan now" }).click();
		await expect.poll(async () => (await inventory()).plan.last).toBeTruthy();
		const first = (await inventory()).backups[0];
		expect(first.includesLibrary).toBe(false);
		expect(first.reason).toBe("scheduled");
		await page.goto("about:blank");
		await stack.ctrl.stop();
		const path = join(stack.ctrl.dataDir, ".backups", "schedule.json");
		const saved = JSON.parse(readFileSync(path, "utf8"));
		writeFileSync(path, JSON.stringify({ ...saved, next: "2000-01-01T00:00:00.000Z" }));
		await stack.ctrl.restart();
		await expect.poll(async () => Date.parse((await inventory()).plan.next)).toBeGreaterThan(Date.now());
		expect((await inventory()).backups).toHaveLength(2);
		await stack.ctrl.restart({ ipc: true });
		expect((await inventory()).backups).toHaveLength(2);
		const child = stack.ctrl.process;
		const reply = new Promise((resolve) => {
			const receive = (msg) => {
				if (msg?.type === "lh:backup-result" && msg.id === 44) {
					child.off("message", receive);
					resolve(msg.ok);
				}
			};
			child.on("message", receive);
		});
		child.send({ type: "lh:backup-before-update", id: 44 });
		expect(await reply).toBe(true);
		const { backups } = await inventory();
		expect(backups.map((b) => b.reason)).toEqual(["pre-update", "scheduled"]);
		expect(backups.some((b) => b.id === first.id)).toBe(false);
	} finally {
		await stack.cleanup();
	}
});
