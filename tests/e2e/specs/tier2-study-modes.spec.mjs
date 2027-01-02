import { test, expect } from "@playwright/test";
import { loginBrowser, prepareStack } from "../helpers/e2e-session.mjs";
import fs from "node:fs";
import path from "node:path";

function formatLocalDate(offsetDays = 0) {
	const d = new Date();
	d.setDate(d.getDate() + offsetDays);
	const y = d.getFullYear();
	const m = String(d.getMonth() + 1).padStart(2, "0");
	const day = String(d.getDate()).padStart(2, "0");
	return `${y}-${m}-${day}`;
}

test("E07 exam proposal rejection, custom mode, vacation overlay on Today, early end restore, and post-pause re-entry", async ({ page }) => {
	test.setTimeout(180000);
	const stack = await prepareStack({ seedProfile: false });
	try {
		const learnerDir = path.join(stack.ctrl.dataDir, "learner");
		fs.mkdirSync(learnerDir, { recursive: true });
		fs.writeFileSync(
			path.join(learnerDir, "competencies.json"),
			JSON.stringify([
				{
					id: "c_kin",
					subject: "Physics",
					topic: "Kinematics",
					title: "Stopping distance",
					aliases: [],
					goalIds: [],
					roadmapNodeIds: [],
					createdAt: "2026-01-01T10:00:00.000Z",
					updatedAt: "2026-01-01T10:00:00.000Z",
				},
			]),
		);
		fs.writeFileSync(
			path.join(learnerDir, "evidence.jsonl"),
			JSON.stringify({
				id: "ev_kin_1",
				dedupeKey: "ev_kin_1",
				at: "2026-01-02T10:00:00.000Z",
				sourceKind: "practice",
				subject: "Physics",
				topic: "Kinematics",
				competencyIds: ["c_kin"],
				promptSummary: "Compute stopping distance",
				original: { outcome: "incorrect", rung: "R0", missClass: "execution", verdict: "Sign slip", gradingMethod: "ai_assessment" },
				adjustments: [],
			}) + "\n",
		);

		await stack.ctrl.start();
		await loginBrowser(page, stack.baseUrl);

		// Set baseline normal daily goal = 35 min
		const profilePut = await page.request.put(stack.baseUrl + "/api/learner/profile", {
			data: { preferences: { dailyGoalMinutes: 35 } },
		});
		expect(profilePut.ok()).toBeTruthy();

		// Create an active exam 6 days away
		const examDate = formatLocalDate(6);
		const goalRes = await page.request.post(stack.baseUrl + "/api/goals", {
			data: { kind: "exam", title: "Physics Midterm", subject: "Physics", examDate, topics: ["Kinematics"] },
		});
		expect(goalRes.status()).toBe(201);

		// 1. Today shows voluntary exam proposal; rejecting activates NOTHING
		await page.goto(stack.baseUrl + "/dashboard");
		const proposal = page.getByTestId("today-exam-proposal");
		await expect(proposal).toBeVisible();
		await expect(proposal).toContainText("Physics Midterm");
		await page.getByTestId("today-exam-proposal-dismiss").click();
		await expect(proposal).toHaveCount(0);
		await expect(page.getByTestId("today-normal-study-mode")).toBeVisible();
		const dailyAfterDismiss = await (await page.request.get(stack.baseUrl + "/api/daily-goal")).json();
		expect(dailyAfterDismiss.dailyGoalMinutes).toBe(35);

		// 2. Profile -> Study modes: create custom mode & activate Vacation now
		await page.goto(stack.baseUrl + "/profile");
		await expect(async () => {
			await page.getByTestId("study-mode-add-custom").click();
			await expect(page.getByTestId("study-mode-editor")).toBeVisible({ timeout: 500 });
		}).toPass({ timeout: 10000 });
		await page.getByTestId("study-mode-name-input").fill("Weekend Calm");
		await page.getByTestId("study-mode-save-btn").click();
		await expect(page.getByTestId("profile-study-modes")).toContainText("Weekend Calm");

		await page.getByTestId("study-mode-activate-vacation").click();
		await expect(page.getByTestId("profile-active-study-mode")).toContainText("Vacation");

		// 3. Today shows active Vacation (daily goal paused); End early restores 35 min normal goal
		await page.goto(stack.baseUrl + "/dashboard");
		const activeBanner = page.getByTestId("today-active-study-mode");
		await expect(activeBanner).toBeVisible();
		await expect(activeBanner).toContainText("Active mode: Vacation");
		await expect(activeBanner).toContainText("Daily goal paused");
		const dailyDuringVacation = await (await page.request.get(stack.baseUrl + "/api/daily-goal")).json();
		expect(dailyDuringVacation.dailyGoalMinutes).toBeNull();

		await page.getByTestId("today-end-mode-early").click();
		await expect(page.getByTestId("today-active-study-mode")).toHaveCount(0);
		await expect(page.getByTestId("today-normal-study-mode")).toBeVisible();
		const dailyAfterEnd = await (await page.request.get(stack.baseUrl + "/api/daily-goal")).json();
		expect(dailyAfterEnd.dailyGoalMinutes).toBe(35);

		// 4. Schedule a past 5-day vacation (ended yesterday) -> Today shows post-pause re-entry + multi-day plan
		const pastSched = await page.request.post(stack.baseUrl + "/api/learner/study-modes", {
			data: {
				action: "schedule_mode",
				modeId: "vacation",
				kind: "range",
				startDate: formatLocalDate(-5),
				endDate: formatLocalDate(-1),
				excludedDates: [],
			},
		});
		expect(pastSched.ok()).toBeTruthy();

		await page.reload();
		const reentry = page.getByTestId("today-pause-reentry");
		await expect(reentry).toBeVisible();
		await expect(reentry).toContainText("Welcome back after 5 days");
		await expect(reentry).toContainText("Multi-day catch-up plan");
		await page.getByTestId("today-reentry-dismiss").click();
		await expect(reentry).toHaveCount(0);
	} finally {
		await stack.cleanup();
	}
});
