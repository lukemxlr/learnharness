import { test, expect } from "@playwright/test";
import { loginBrowser, prepareStack } from "../helpers/e2e-session.mjs";
import fs from "node:fs";
import path from "node:path";

test("E06 recurring error patterns, personal strategies without tutor, separated rating/trend, and harmless rejections", async ({ page }) => {
	test.setTimeout(180000);
	const stack = await prepareStack({ seedProfile: false });
	try {
		const learnerDir = path.join(stack.ctrl.dataDir, "learner");
		fs.mkdirSync(learnerDir, { recursive: true });

		const evidence = [
			{
				id: "ev_math_1",
				dedupeKey: "ev_math_1",
				at: "2026-01-10T10:00:00.000Z",
				sourceKind: "practice",
				subject: "Mathematics",
				topic: "Quadratics",
				competencyIds: ["c_math"],
				promptSummary: "Expand -(x - 4)^2",
				original: {
					outcome: "incorrect",
					rung: "R0",
					missClass: "execution",
					verdict: "Dropped outer minus sign",
					gradingMethod: "ai_assessment",
				},
				adjustments: [],
			},
			{
				id: "ev_phys_1",
				dedupeKey: "ev_phys_1",
				at: "2026-01-12T10:00:00.000Z",
				sourceKind: "practice",
				subject: "Physics",
				topic: "Kinematics",
				competencyIds: ["c_phys"],
				promptSummary: "Compute braking distance with negative acceleration",
				original: {
					outcome: "incorrect",
					rung: "R0",
					missClass: "execution",
					verdict: "Sign flip in deceleration term",
					gradingMethod: "ai_assessment",
				},
				adjustments: [],
			},
			{
				id: "ev_phys_future_kin",
				dedupeKey: "ev_phys_future_kin",
				at: "2099-01-01T10:00:00.000Z",
				sourceKind: "practice",
				subject: "Physics",
				topic: "Kinematics",
				competencyIds: ["c_phys"],
				promptSummary: "Compute stopping time with unit conversion",
				original: {
					outcome: "solved",
					rung: "R0",
					missClass: null,
					verdict: "Solved independently",
					gradingMethod: "ai_assessment",
				},
				adjustments: [],
			},
			{
				id: "ev_phys_future_unrelated",
				dedupeKey: "ev_phys_future_unrelated",
				at: "2099-01-02T10:00:00.000Z",
				sourceKind: "practice",
				subject: "Physics",
				topic: "Optics",
				competencyIds: ["c_phys"],
				promptSummary: "Compute focal length of a thin lens",
				original: {
					outcome: "solved",
					rung: "R0",
					missClass: null,
					verdict: "Solved independently",
					gradingMethod: "ai_assessment",
				},
				adjustments: [],
			},
		];
		fs.writeFileSync(
			path.join(learnerDir, "evidence.jsonl"),
			evidence.map((e) => JSON.stringify(e)).join("\n") + "\n",
		);

		const futureExpiry = "2099-12-31T00:00:00.000Z";
		const observations = [
			{
				id: "obs_pat_1",
				kind: "observed_pattern",
				scope: "general",
				competencyIds: ["c_math", "c_phys"],
				statement: "Negative signs get dropped across algebra and kinematics.",
				falsificationCondition: "two clean independent solutions with negative terms",
				evidenceIds: ["ev_math_1", "ev_phys_1"],
				status: "unconfirmed",
				createdAt: "2026-01-13T10:00:00.000Z",
				updatedAt: "2026-01-13T10:00:00.000Z",
				expiresAt: futureExpiry,
			},
			{
				id: "obs_scaf_reject",
				kind: "effective_scaffold",
				scope: "subject",
				subject: "Physics",
				competencyIds: ["c_phys"],
				statement: "Always convert to CGS units first.",
				falsificationCondition: "learner prefers SI units",
				evidenceIds: ["ev_phys_1"],
				status: "unconfirmed",
				createdAt: "2026-01-13T11:00:00.000Z",
				updatedAt: "2026-01-13T11:00:00.000Z",
				expiresAt: futureExpiry,
			},
			{
				id: "obs_scaf_accept",
				kind: "effective_scaffold",
				scope: "subject",
				subject: "Mathematics",
				competencyIds: ["c_math"],
				statement: "Rewrite minus signs in front of brackets before expanding.",
				falsificationCondition: "sign slips continue after rewriting",
				evidenceIds: ["ev_math_1"],
				status: "unconfirmed",
				createdAt: "2026-01-13T12:00:00.000Z",
				updatedAt: "2026-01-13T12:00:00.000Z",
				expiresAt: futureExpiry,
			},
		];
		fs.writeFileSync(path.join(learnerDir, "observations.json"), JSON.stringify(observations));

		await stack.ctrl.start();
		await loginBrowser(page, stack.baseUrl);

		// 1. Recurring error patterns on /progress/errors
		await page.goto(stack.baseUrl + "/progress/errors");
		const patternsSection = page.getByTestId("recurring-error-patterns");
		await expect(patternsSection).toBeVisible();

		const calcPattern = patternsSection.locator("article").filter({ hasText: "Calculation" }).first();
		await expect(calcPattern).toContainText("Unconfirmed hypothesis");
		await expect(calcPattern).toContainText("Mathematics");
		await expect(calcPattern).toContainText("Physics");
		await expect(calcPattern.getByRole("link", { name: /Expand -\(x - 4\)\^2/ })).toHaveAttribute(
			"href",
			/entry=ev_math_1#evidence-ev_math_1/,
		);

		// Adjust & confirm recurring pattern
		await calcPattern.getByRole("button", { name: "Adjust & confirm" }).click();
		await calcPattern.getByLabel("Pattern name").fill("Sign & arithmetic slips");
		await calcPattern.getByLabel("Your note (optional)").fill("Check outer minus signs twice.");
		await calcPattern.getByRole("button", { name: "Save & confirm" }).click();
		await expect(patternsSection).toContainText("Confirmed pattern");
		await expect(patternsSection).toContainText("Sign & arithmetic slips");

		// Dismiss tutor observed_pattern hypothesis without affecting profile preferences
		const tutorPat = page.getByTestId("tutor-pattern-obs_pat_1");
		await expect(tutorPat).toContainText("Tutor hypothesis · Unconfirmed");
		await expect(tutorPat.getByRole("link", { name: /Expand -\(x - 4\)\^2/ })).toBeVisible();
		await tutorPat.getByRole("button", { name: "Dismiss" }).click();
		await expect(tutorPat).toHaveCount(0);

		// Reload and confirm persistence
		await page.reload();
		await expect(page.getByTestId("recurring-error-patterns")).toContainText("Confirmed pattern");
		await expect(page.getByTestId("recurring-error-patterns")).toContainText("Sign & arithmetic slips");
		await expect(page.getByTestId("tutor-pattern-obs_pat_1")).toHaveCount(0);

		// Manual error notes with the same cause produce clickable #error-note-<id> example links (Finding 6)
		await expect(async () => {
			if (!(await page.getByLabel("Custom cause").isVisible())) {
				await page.getByText("Causes, correction and files").click();
			}
			await page.getByLabel("Custom cause").fill("");
			await page.getByLabel("Custom cause").fill("Bracket slip");
			await expect(page.getByRole("button", { name: "Add cause" })).toBeEnabled({ timeout: 500 });
		}).toPass({ timeout: 10000 });
		await page.getByLabel("Task or quick note").fill("First manual bracket task");
		await page.getByRole("button", { name: "Add cause" }).click();
		await expect(page.getByLabel("Bracket slip")).toBeChecked();
		await page.getByRole("button", { name: "Save error" }).click();
		await expect(page.locator("article").filter({ hasText: "First manual bracket task" })).toBeVisible();

		await page.getByLabel("Task or quick note").fill("Second manual bracket task");
		await page.getByText("Causes, correction and files").click();
		await page.getByLabel("Custom cause").fill("Bracket slip");
		await page.getByRole("button", { name: "Add cause" }).click();
		await page.getByRole("button", { name: "Save error" }).click();

		const manualPattern = page
			.getByTestId("recurring-error-patterns")
			.locator("article")
			.filter({ hasText: "Bracket slip" })
			.first();
		await expect(manualPattern).toContainText("Unconfirmed hypothesis");
		await expect(manualPattern.getByRole("link", { name: /First manual bracket task/ })).toHaveAttribute(
			"href",
			/^#error-note-/,
		);

		// 2. Personal strategies without tutor on /profile
		await page.goto(stack.baseUrl + "/profile");
		await expect(async () => {
			await page.getByTestId("profile-pref-notes").fill("Keep baseline note intact");
			await expect(page.getByTestId("profile-save-top")).toBeEnabled({ timeout: 500 });
		}).toPass({ timeout: 10000 });
		await page.getByTestId("profile-new-strategy-description").fill("Write physical units on every line.");
		await page.getByTestId("profile-new-strategy-scope").selectOption("subjects");
		await page.getByTestId("profile-new-strategy-subjects").fill("Physics");
		await page.getByTestId("profile-new-strategy-task-type").fill("Kinematics");
		await page.getByTestId("profile-add-strategy-btn").click();

		const ownCard = page
			.getByTestId("profile-learning-strategies")
			.locator("article")
			.filter({ hasText: "Write physical units on every line." });
		await expect(ownCard).toContainText("Active");
		await expect(ownCard).toContainText("Personal strategy");
		await expect(ownCard).toContainText("Physics · Kinematics");

		// Increment usage and set subjective rating separately from observed trend
		await ownCard.getByRole("button", { name: "Used (+1)" }).click();
		await expect(ownCard).toContainText("Used 1 time");
		await ownCard.getByRole("button", { name: "Mixed results" }).click();
		await ownCard.getByPlaceholder("When does this help or get in the way?").fill("Helps catch unit slips.");

		// Observed trend is shown separately with explicit non-causal disclaimer, excluding unrelated Optics task
		await expect(ownCard).toContainText("Observed development on comparable tasks");
		await expect(ownCard).toContainText("Before (Physics · Kinematics): 0/1 solved independently");
		await expect(ownCard).toContainText("Since added: 1/1 solved independently");
		await expect(ownCard).toContainText("does not prove this strategy caused it");

		// Pause strategy and save profile
		await ownCard.getByRole("button", { name: "Pause" }).click();
		await expect(ownCard).toContainText("Paused");
		await page.getByTestId("profile-save-top").click();
		await expect(page.getByTestId("profile-status-banner")).toContainText("Learning profile saved.");

		await page.reload();
		const reloadedCard = page
			.getByTestId("profile-learning-strategies")
			.locator("article")
			.filter({ hasText: "Write physical units on every line." });
		await expect(reloadedCard).toContainText("Paused");
		await expect(reloadedCard).toContainText("Used 1 time");
		await expect(reloadedCard.getByRole("button", { name: "Mixed results" })).toHaveAttribute("aria-pressed", "true");

		// 3. Tutor suggestions in Profile -> Suggestions: reject leaves preferences intact, accept as strategy saves it
		await page.getByRole("button", { name: "Suggestions", exact: true }).click();
		const rejectCard = page.getByTestId("proposal-obs_scaf_reject");
		await expect(rejectCard).toContainText("Tutor strategy suggestion");
		await expect(rejectCard.getByRole("link", { name: /braking distance/ })).toBeVisible();
		await rejectCard.getByRole("button", { name: "Reject" }).click();
		await expect(rejectCard).toHaveCount(0);
		await expect(page.getByTestId("profile-pref-notes")).toHaveValue("Keep baseline note intact");

		const acceptCard = page.getByTestId("proposal-obs_scaf_accept");
		await expect(acceptCard).toBeVisible();
		// Comma-only subjects must keep Accept disabled (Finding 3)
		await acceptCard.getByLabel("Strategy subjects").fill(" , , ");
		await expect(acceptCard.getByRole("button", { name: "Accept" })).toBeDisabled();
		await acceptCard.getByLabel("Strategy subjects").fill("Mathematics");
		await expect(acceptCard.getByRole("button", { name: "Accept" })).toBeEnabled();
		await acceptCard.getByRole("button", { name: "Accept" }).click();
		await expect(acceptCard).toHaveCount(0);

		const adoptedCard = page
			.getByTestId("profile-learning-strategies")
			.locator("article")
			.filter({ hasText: "Rewrite minus signs in front of brackets before expanding." });
		await expect(adoptedCard).toContainText("From tutor suggestion");
		await expect(adoptedCard).toContainText("Mathematics");
		await expect(page.getByTestId("profile-pref-notes")).toHaveValue("Keep baseline note intact");
	} finally {
		await stack.cleanup();
	}
});
