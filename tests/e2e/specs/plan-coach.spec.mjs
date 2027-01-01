import { expect, test } from "@playwright/test";
import { bootStack, loginBrowser } from "../helpers/e2e-session.mjs";

test("D08: one coach survives tab changes and persists quiet mode beside the daily goal", async ({ page }) => {
	test.setTimeout(180_000);
	const stack = await bootStack({ seedProfile: false });
	try {
		await loginBrowser(page, stack.baseUrl);
		const endpoint = stack.baseUrl + "/api/goals";
		const response = await page.request.post(endpoint, {
			data: { kind: "learning_goal", title: "Fractions", subject: "Math", topics: ["Denominators"] },
		});
		expect(response.status()).toBe(201);
		const { goal } = await response.json();
		await page.goto(stack.baseUrl + "/exams/" + goal.id);
		const coach = page.getByRole("complementary", { name: "Plan coach" });
		await expect(coach).toHaveCount(1);
		await page.getByRole("tab", { name: "Readiness & Gaps" }).click();
		await expect(coach).toHaveCount(0);
		await page.getByRole("tab", { name: "Study Plan", exact: true }).click();
		await expect(coach).toHaveCount(1);
		await coach.getByText(/Coach settings/).click();
		await coach.getByRole("radio", { name: /Zurückhaltend/ }).check();
		await coach.getByRole("button", { name: "Save coach settings" }).click();
		await expect(coach.getByText(/Coach settings/)).toContainText("Zurückhaltend");
		await page.reload();
		await expect(coach).toHaveCount(1);
		await expect(coach.getByText(/Coach settings/)).toContainText("Zurückhaltend");
		await expect(coach).not.toContainText("Focus on one topic");
		await coach.getByRole("button", { name: "Ask for tips" }).click();
		await expect(coach).toContainText("Focus on one topic");
	} finally {
		await stack.cleanup();
	}
});
