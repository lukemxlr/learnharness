import { expect, test } from "@playwright/test";
import path from "node:path";
import { bootStack, loginApi, loginBrowser } from "../helpers/e2e-session.mjs";

test.setTimeout(180_000);

async function tabTo(page, target) {
	await expect(target).toBeVisible();
	for (let i = 0; i < 30; i++) {
		if (await target.evaluate(el => el === document.activeElement)) break;
		await page.keyboard.press("Tab");
	}
	await expect(target).toBeFocused();
	await expect(target).toBeInViewport();
	await expect(target).toHaveCSS("outline-style", "solid");
}

test("A05: reach topic 98 and its actions using only the keyboard", async ({ page }) => {
	const stack = await bootStack();
	try {
		const { cookie } = await loginApi(stack.baseUrl);
		const response = await fetch(stack.baseUrl + "/api/goals", {
			method: "POST", headers: { Cookie: cookie, "Content-Type": "application/json" },
			body: JSON.stringify({ kind: "learning_goal", title: "Mechanics", subject: "Physics",
				topics: Array.from({ length: 100 }, (_, i) => "Motion " + (i + 1)) }),
		});
		expect(response.status).toBe(201);
		const { goal } = await response.json();
		await loginBrowser(page, stack.baseUrl);
		let lesson;
		for (const width of [1440, 820]) {
			await page.setViewportSize({ width, height: 900 });
			await page.goto(stack.baseUrl + "/exams/" + goal.id);
			const search = page.getByRole("searchbox", { name: "Search topics" });
			await tabTo(page, search);
			await page.keyboard.press("Shift+Tab");
			await expect(search).not.toBeFocused();
			await page.keyboard.press("Tab");
			await expect(search).toBeFocused();
			await page.keyboard.press("ControlOrMeta+A");
			await page.keyboard.type("motion 98");
			const topic = page.locator("[data-topic-id] button").filter({ hasText: "Motion 98" }).first();
			await tabTo(page, topic);
			if (process.env.LH_E2E_ARTIFACTS_DIR) await page.screenshot({
				path: path.join(process.env.LH_E2E_ARTIFACTS_DIR, "keyboard-topic-" + width + ".png"),
			});
			await page.keyboard.press("Enter");
			const details = page.getByLabel("Topic details", { exact: true });
			await expect(details).toContainText("Motion 98");
			await tabTo(page, details.getByRole("button", { name: "Close topic details" }));
			await page.keyboard.press("Enter");
			await expect(topic).toBeFocused();
			await page.keyboard.press("Enter");
			await tabTo(page, details.getByRole("button", { name: lesson ? "Continue Learning" : "Learn Topic" }));
			await page.keyboard.press("Enter");
			await page.waitForURL(/\/chat\/[^/]+$/);
			lesson ??= page.url();
			expect(page.url()).toBe(lesson);
		}
	} finally {
		await stack.cleanup();
	}
});

test("A02: graph draft stays readable beside attachment actions in split view", async ({ browser }) => {
	const stack = await bootStack();
	const context = await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 320, height: 1024 } });
	try {
		const page = await context.newPage();
		await loginBrowser(page, stack.baseUrl);
		await page.goto(stack.baseUrl + "/graph");
		const form = page.locator("form[data-attachment-composer]");
		const editor = form.locator('[contenteditable="true"]');
		const draft = "Explain motion in a straight line";
		await editor.fill(draft, { timeout: 45_000 });
		for (const width of [320, 375, 507, 820, 320]) {
			await page.setViewportSize({ width, height: 1024 });
			await expect(editor).toHaveText(draft);
			await expect.poll(() => editor.evaluate(el => el.clientWidth)).toBeGreaterThanOrEqual(200);
			if (process.env.LH_E2E_ARTIFACTS_DIR) await page.screenshot({
				path: path.join(process.env.LH_E2E_ARTIFACTS_DIR, "graph-draft-" + width + ".png"),
			});
			for (const name of ["Attach files", "From Library", "Start session"]) {
				const button = form.getByRole("button", { name, exact: true });
				await expect(button).toBeInViewport({ ratio: 1 });
				if (width <= 507) expect((await button.boundingBox()).y).toBeGreaterThanOrEqual(
					await editor.evaluate(el => el.getBoundingClientRect().bottom));
			}
			expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
		}
	} finally {
		await context.close();
		await stack.cleanup();
	}
});
