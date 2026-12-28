import path from "node:path";
import { expect, test } from "@playwright/test";
import { bootStack, loginApi, loginBrowser } from "../helpers/e2e-session.mjs";

test("A05: search, return and open a deep link in a hundred-topic plan", async ({ page }) => {
	test.setTimeout(120_000);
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
		expect(goal.nodes).toHaveLength(100);
		await loginBrowser(page, stack.baseUrl);
		const url = stack.baseUrl + "/exams/" + goal.id;
		await page.goto(url);
		const panel = page.locator("#workspace-tabpanel");
		const search = panel.getByRole("searchbox", { name: "Search topics" });
		await expect(search).toBeVisible();
		const next = panel.getByRole("region", { name: "Next step" });
		await expect(next).toContainText("is your next core topic");
		const reason = await next.innerText();
		if (process.env.LH_E2E_ARTIFACTS_DIR) {
			await page.screenshot({ path: path.join(process.env.LH_E2E_ARTIFACTS_DIR, "a05-plan.png") });
		}
		await search.fill("motion 98");
		await expect(panel.getByText("Motion 98", { exact: true })).toBeVisible();
		expect(await next.innerText()).toBe(reason);
		await page.reload();
		await expect(search).toHaveValue("motion 98");
		await search.clear();
		await panel.getByRole("button", { name: /Show all 100/ }).click();
		const last = panel.getByText("Motion 98", { exact: true });
		await last.scrollIntoViewIfNeeded();
		await expect(last).toBeInViewport();
		await last.click();
		await page.getByLabel("Topic details", { exact: true }).getByRole("button", { name: "Learn Topic" }).click();
		await page.waitForURL(/\/chat\/[^/]+$/);
		const lesson = page.url();
		await page.goBack();
		await expect(last).toBeInViewport();
		await last.click();
		await page.getByLabel("Topic details", { exact: true }).getByRole("button", { name: "Continue Learning" }).click();
		await expect(page).toHaveURL(lesson);
		await page.setViewportSize({ width: 820, height: 900 });
		await page.goto(url + "?tab=plan&topic=" + encodeURIComponent(goal.nodes[80].id));
		await expect(page.getByLabel("Topic details", { exact: true })).toContainText("Motion 81");
		await page.getByRole("button", { name: "Close topic details" }).click();
		await expect(panel.getByText("Motion 81", { exact: true })).toBeInViewport();
		expect(await panel.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
		const startCheck = async () => {
			await page.goto(url + "?tab=plan&topic=" + encodeURIComponent(goal.nodes[97].id));
			const inspector = page.getByLabel("Topic details", { exact: true });
			await inspector.getByText("More study options").click();
			await inspector.getByRole("button", { name: /Check Without Hints/ }).click();
			await page.waitForURL(/\/chat\/[^/]+$/);
			return page.url();
		};
		const first = await startCheck();
		expect(first).not.toBe(lesson);
		expect(await startCheck()).not.toBe(first);
	} finally {
		await stack.cleanup();
	}
});
