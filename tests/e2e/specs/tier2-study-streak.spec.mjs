import { test, expect } from "@playwright/test";
import { loginBrowser, prepareStack } from "../helpers/e2e-session.mjs";

function formatLocalDate(offsetDays = 0) {
	const d = new Date();
	d.setDate(d.getDate() + offsetDays);
	const y = d.getFullYear();
	const m = String(d.getMonth() + 1).padStart(2, "0");
	const day = String(d.getDate()).padStart(2, "0");
	return `${y}-${m}-${day}`;
}

test("E08: personal study streak bridges auto-ended vacation and missed daily goal, shows achievements, and deduplicates congratulations", async ({ page }) => {
	const stack = await prepareStack({ seedProfile: false });
	try {
		await stack.ctrl.start();
		await loginBrowser(page, stack.baseUrl);

		// Set a 35-min daily goal (which we will intentionally miss to verify default streak preservation)
		const profilePut = await page.request.put(stack.baseUrl + "/api/learner/profile", {
			data: { preferences: { dailyGoalMinutes: 35 } },
		});
		expect(profilePut.ok()).toBeTruthy();

		// Log 3 days of 15 min external learning time (below 35-min goal) followed by an auto-ended 2-day vacation
		for (const offset of [-5, -4, -3]) {
			const res = await page.request.post(stack.baseUrl + "/api/daily-goal", {
				data: { action: "addExternal", date: formatLocalDate(offset), minutes: 15, subject: "Mathematics", activity: "Exercises" },
			});
			expect(res.ok()).toBeTruthy();
		}
		const vacRes = await page.request.post(stack.baseUrl + "/api/learner/study-modes", {
			data: {
				action: "schedule_mode",
				modeId: "vacation",
				kind: "range",
				startDate: formatLocalDate(-2),
				endDate: formatLocalDate(-1),
				excludedDates: [],
			},
		});
		expect(vacRes.ok()).toBeTruthy();

		// 1. Today shows active 3-day streak + one subtle congratulation for 3-day streak
		await page.goto(stack.baseUrl + "/dashboard");
		await expect(page.getByTestId("today-streak-strip")).toContainText("Study streak: 3 days");
		const celeb = page.getByTestId("milestone-celebration-banner");
		await expect(celeb).toBeVisible();
		await expect(celeb).toContainText("3-day study streak");
		await expect(celeb).toHaveAttribute("data-animated", "true");

		await expect(async () => {
			await page.getByTestId("dismiss-celebration-btn").click();
			await expect(celeb).toHaveCount(0, { timeout: 1000 });
		}).toPass({ timeout: 10000 });

		// Retroactive time correction must NOT trigger a duplicate congratulation
		const corrRes = await page.request.post(stack.baseUrl + "/api/daily-goal", {
			data: { action: "addCorrection", date: formatLocalDate(-4), minutes: 5, note: "Retroactive fix" },
		});
		expect(corrRes.ok()).toBeTruthy();
		await page.reload();
		await expect(page.getByTestId("today-streak-strip")).toContainText("Study streak: 3 days");
		await expect(page.getByTestId("milestone-celebration-banner")).toHaveCount(0);

		// 2. Activity page shows streak card & configurable rules (disable animation, add Sunday rest day)
		await page.goto(stack.baseUrl + "/activity");
		await expect(page.getByTestId("activity-streak-card")).toBeVisible();
		await expect(page.getByTestId("streak-current-value")).toContainText("3 days");
		await expect(page.getByTestId("streak-best-value")).toContainText("Personal best: 3 days");
		await expect(page.getByTestId("activity-milestone-active_days:100")).toBeVisible();
		await expect(page.getByTestId("activity-milestone-subject_hours:mathematics:50")).toBeVisible();

		await expect(async () => {
			if (!(await page.getByTestId("streak-settings-form").isVisible())) {
				await page.getByTestId("streak-settings-toggle").click();
			}
			await expect(page.getByTestId("streak-settings-form")).toBeVisible({ timeout: 500 });
		}).toPass({ timeout: 10000 });
		await page.getByTestId("streak-rest-day-6").check();
		await page.getByTestId("streak-animations-enabled").uncheck();
		await page.getByTestId("streak-settings-save").click();
		await expect(page.getByTestId("activity-streak-card")).toContainText("Rest: Sun");

		// 3. Progress page shows all 6 achievement categories + custom milestone with remaining progress & animation-off celebration
		await page.goto(stack.baseUrl + "/progress");
		await expect(page.getByTestId("achievements-collection")).toBeVisible();
		for (const cat of ["regularity", "endurance", "subject_knowledge", "improvement", "independence", "exam_prep"]) {
			await expect(page.getByTestId(`achievement-category-${cat}`)).toBeVisible();
		}

		await expect(async () => {
			if (!(await page.getByTestId("custom-milestone-form").isVisible())) {
				await page.getByTestId("custom-milestone-add-toggle").click();
			}
			await expect(page.getByTestId("custom-milestone-form")).toBeVisible({ timeout: 500 });
		}).toPass({ timeout: 10000 });
		await page.getByTestId("custom-milestone-title-input").fill("First 2 active days");
		await page.getByTestId("custom-milestone-target-input").fill("2");
		await page.getByTestId("custom-milestone-save").click();
		await expect(page.getByTestId("achievements-collection")).toContainText("First 2 active days");

		// Newly reached custom milestone celebrates with animations disabled (data-animated="false")
		await page.reload();
		const customCeleb = page.getByTestId("milestone-celebration-banner");
		await expect(customCeleb).toBeVisible();
		await expect(customCeleb).toContainText("First 2 active days");
		await expect(customCeleb).toHaveAttribute("data-animated", "false");
	} finally {
		await stack.cleanup();
	}
});
