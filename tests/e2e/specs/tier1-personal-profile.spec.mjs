import { expect, test } from "@playwright/test";
import { bootStack, loginBrowser } from "../helpers/e2e-session.mjs";

test.setTimeout(180_000);

test("C02: voluntary 3-step learning profile supports skip, conditional fields, all 4 entry points, mastery isolation, and deletion", async ({ page }) => {
	const stack = await bootStack({ seedProfile: false });
	try {
		await loginBrowser(page, stack.baseUrl);
		await page.goto(stack.baseUrl + "/dashboard");

		// 1. Entry point 1 (Einstieg / ColdStart): skipping works cleanly without input.
		const banner = page.getByTestId("cold-start-profile-banner");
		await expect(banner).toBeVisible();
		await page.getByTestId("cold-start-profile-skip").click();
		await expect(page.getByTestId("cold-start-profile-skipped")).toBeVisible();

		// 2. Reopen 3-step wizard from ColdStart, verify conditional background fields, and save.
		await page.getByTestId("cold-start-profile-reopen").click();
		const wizard = page.getByTestId("personal-profile-wizard");
		await expect(wizard).toBeVisible();

		// Step 1: Background conditional follow-ups
		await expect(wizard.getByTestId("profile-bg-followups")).toHaveCount(0);
		await wizard.getByTestId("profile-bg-kind-school").click();
		await expect(wizard.getByTestId("profile-bg-field-schoolType")).toBeVisible();
		await expect(wizard.getByTestId("profile-bg-field-fieldOfStudy")).toHaveCount(0);
		await wizard.getByTestId("profile-bg-field-schoolType").fill("Gymnasium");

		// Switching to University drops school follow-up fields and reveals university fields
		await wizard.getByTestId("profile-bg-kind-university").click();
		await expect(wizard.getByTestId("profile-bg-field-schoolType")).toHaveCount(0);
		await expect(wizard.getByTestId("profile-bg-field-fieldOfStudy")).toBeVisible();
		await wizard.getByTestId("profile-bg-field-fieldOfStudy").fill("Computer Science");
		await wizard.getByTestId("profile-bg-field-semester").fill("4");

		// Step 2: Learning goals & subjects with target grade
		await wizard.getByTestId("wizard-next").click();
		await expect(wizard.getByTestId("profile-mastery-separation-note")).toBeVisible();
		await wizard.getByTestId("profile-goal-exam_prep").click();
		await wizard.getByTestId("profile-goal-long_term_mastery").click();
		await wizard.getByTestId("profile-new-subject-name").fill("Algorithms");
		await wizard.getByTestId("profile-new-subject-grade").fill("1.0");
		await wizard.getByTestId("profile-new-subject-difficulties").fill("Dynamic programming");
		await wizard.getByTestId("profile-add-subject-btn").click();
		await expect(wizard.getByTestId("profile-subject-card-sub_algorithms")).toBeVisible();

		// Step 3: Preferences + C03 privacy note
		await wizard.getByTestId("wizard-next").click();
		await expect(wizard.getByTestId("profile-tutor-privacy-note")).toBeVisible();
		await wizard.getByTestId("profile-pref-depth-detailed").click();
		await wizard.getByTestId("profile-pref-daily-goal").fill("45");
		await wizard.getByTestId("profile-pref-notes").fill("Prefer visual intuition before proofs");
		await wizard.getByTestId("wizard-save").click();

		await expect(wizard).toHaveCount(0);
		await expect(page.getByTestId("cold-start-profile-summary-text")).toContainText("Computer Science");
		await expect(page.getByTestId("cold-start-profile-summary-text")).toContainText("Algorithms");

		// 3. Entry point 2 (Sidebar -> All areas -> pin & navigate to /profile)
		await page.getByTestId("nav-all-areas").click();
		const profileArea = page.locator('[data-area="profile"]').last();
		await expect(profileArea).toBeVisible();
		await profileArea.locator('[data-adjust="pin"]').click();
		await page.getByRole("button", { name: "Close all areas" }).click();
		await expect(page.getByTestId("nav-personal-profile")).toBeVisible();
		await page.getByTestId("nav-personal-profile").click();
		await expect(page).toHaveURL(/\/profile$/);
		await expect(page.getByTestId("profile-bg-field-fieldOfStudy")).toHaveValue("Computer Science");
		await expect(page.getByTestId("profile-subject-grade-sub_algorithms")).toHaveValue("1.0");

		// 4. Entry point 3 (Settings + C01 search): identical data visible & navigates cleanly
		await page.getByRole("button", { name: "Settings", exact: true }).click();
		const settings = page.getByTestId("settings-dialog");
		await expect(settings).toBeVisible();
		await settings.getByTestId("settings-search-input").fill("Wo bearbeite ich mein Lernprofil?");
		await expect(settings.getByTestId("settings-result-study.personal-profile")).toBeVisible();
		await settings.getByTestId("settings-search-input").press("Enter");
		await expect(settings.getByTestId("settings-personal-profile-summary")).toContainText("Computer Science");
		await expect(settings.getByTestId("settings-personal-profile-summary")).toContainText("Algorithms");
		await settings.getByTestId("settings-open-personal-profile").click();
		await expect(settings).toHaveCount(0);
		await expect(page).toHaveURL(/\/profile$/);

		// 5. Entry point 4 (Progress /memory): verified mastery stays empty (0 competencies), and links back to /profile
		await page.getByTestId("profile-link-progress").click();
		await expect(page).toHaveURL(/\/memory$/);
		await expect(page.getByText("See what you can do on your own")).toBeVisible();
		const memRes = await page.request.get(stack.baseUrl + "/api/learner/memory");
		expect(memRes.ok()).toBe(true);
		const memData = await memRes.json();
		expect(memData.competencies).toHaveLength(0);
		expect(memData.evidence).toHaveLength(0);
		expect(memData.watchpoints).toHaveLength(0);

		await page.getByTestId("memory-open-personal-profile").click();
		await expect(page).toHaveURL(/\/profile$/);

		// 6. Edit on /profile -> identical change reflects in Settings, then partial + full delete
		await page.getByTestId("profile-bg-field-fieldOfStudy").fill("Applied Mathematics");
		await page.getByTestId("profile-save-top").click();
		await expect(page.getByTestId("profile-status-banner")).toContainText("Learning profile saved.");

		await page.getByRole("button", { name: "Settings", exact: true }).click();
		await expect(page.getByTestId("settings-personal-profile-summary")).toContainText("Applied Mathematics");
		await page.keyboard.press("Escape");
		await expect(page.getByTestId("settings-dialog")).toHaveCount(0);

		// Clear preferences section only
		await page.getByTestId("profile-clear-preferences").click();
		await expect(page.getByTestId("profile-status-banner")).toContainText("Preferences cleared.");
		await expect(page.getByTestId("profile-pref-daily-goal")).toHaveValue("");
		await expect(page.getByTestId("profile-subject-card-sub_algorithms")).toBeVisible();

		// Full delete with confirmation
		await page.getByTestId("profile-delete-all").click();
		await page.getByTestId("profile-delete-confirm").click();
		await expect(page.getByTestId("profile-status-banner")).toContainText("Learning profile deleted.");
		await expect(page.getByTestId("profile-bg-followups")).toHaveCount(0);
		await expect(page.getByTestId("profile-subject-card-sub_algorithms")).toHaveCount(0);
	} finally {
		await stack.cleanup();
	}
});
