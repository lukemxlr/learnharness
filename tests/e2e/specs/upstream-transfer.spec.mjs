import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { bootStack, createChatSession, loginApi, loginBrowser } from "../helpers/e2e-session.mjs";

test("W3: preview, cancel, retry and start the returned profile on a new server", async ({ page }) => {
	test.setTimeout(240_000);
	const stack = await bootStack({ seedProfile: false });
	try {
		const { cookie } = await loginApi(stack.baseUrl);
		const chat = await createChatSession(stack.baseUrl, cookie, { title: "Switch test" });
		await loginBrowser(page, stack.baseUrl);
		await page.getByTestId("settings-entry").click();
		await page.getByTestId("settings-nav-general").click();
		const panel = page.getByTestId("profile-switch");
		await panel.locator("summary").first().click();
		const button = name => panel.getByRole("button", { name, exact: true });
		const preview = async () => {
			await button("Preview transfer").click();
			await expect(panel.getByText("Review before creating")).toBeVisible({ timeout: 30000 });
		};
		const confirm = async () => {
			await button("Create new profile").click();
			await expect(panel.getByText("New profile created")).toBeVisible({ timeout: 30000 });
			await button("Done").click();
		};
		const name = panel.getByLabel("New profile name");
		await name.fill("sample");
		await preview();
		await button("Cancel").click();
		await preview();
		await confirm();
		await name.fill("sample");
		await button("Preview transfer").click();
		await expect(panel.getByRole("alert")).toContainText("already exists");

		const parent = path.dirname(stack.ctrl.dataDir);
		const root = path.join(parent, fs.readdirSync(parent).find(n => n.startsWith(".lh-transfers-")));
		const bundle = path.join(root, "original-sample");
		const file = path.join(bundle, "data", "chats", chat.id + ".json");
		const original = JSON.parse(fs.readFileSync(file, "utf8"));
		await page.setViewportSize({ width: 820, height: 1180 });
		await panel.getByLabel("Direction").selectOption("back");
		await name.fill("new");
		await preview();
		original.title = "Edited after preview";
		fs.writeFileSync(file, JSON.stringify(original));
		await button("Create new profile").click();
		await expect(panel.getByRole("alert")).toContainText("changed");
		expect(fs.existsSync(path.join(root, "fork-new"))).toBe(false);
		await preview();
		await confirm();
		await name.fill("again");
		await preview();
		await confirm();
		fs.renameSync(path.join(bundle, ".backups"), path.join(bundle, "withheld"));
		await name.fill("missing");
		await button("Preview transfer").click();
		await expect(panel.getByRole("alert")).toContainText("missing");
		expect(fs.existsSync(path.join(root, "fork-missing"))).toBe(false);

		await stack.ctrl.stop();
		stack.ctrl.dataDir = path.join(root, "fork-new", "data");
		await stack.ctrl.initAuth();
		const { baseUrl } = await stack.ctrl.start();
		const login = await loginApi(baseUrl);
		const res = await fetch(baseUrl + "/api/chats/" + chat.id, { headers: { Cookie: login.cookie } });
		expect(res.ok).toBe(true);
		expect(await res.text()).toContain("Edited after preview");
	} finally {
		await stack.cleanup();
	}
});
